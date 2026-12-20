import React, { useState, useEffect, useMemo, useRef, useCallback, memo } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {
  CandlestickChart,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  RefreshCw,
  X,
  Eye,
  EyeOff,
  GripHorizontal,
  Loader2,
  AlertCircle,
  GitCompareArrows,
  Maximize2,
  Minimize2,
} from 'lucide-react';
import { sessionAPI } from '../api/client';
import { cn, VisuallyHidden } from './ui/primitives';
import {
  INTERVAL_MS,
  resolveChartIntervalForStrategy,
  computeCandlestickIndicators,
  computeMACD,
  getMacdHistogramBarStyle,
  computeEfficiencyRatioSeries,
  computeNoiseBandSeries,
  detectMacdDivConvPattern,
  findNearestCandleIndex,
  buildTradeChartMarkers,
  mergePrependCandles,
  computeRightPadBars,
  clampFloatViewport,
  computeAnchoredFloatZoom,
  resolveVerticalBadgePositions,
} from '../utils/candlestickIndicators';
import { resolveStrategyConfig } from '../utils/strategyConfig.js';

// Binance-authentic palette harmonized with dark trading terminal
const BINANCE_UP = '#0ecb81';
const BINANCE_DOWN = '#f6465d';
const BINANCE_BG = '#0b0e11';
const BINANCE_GRID = 'rgba(132, 142, 156, 0.11)';
const BINANCE_AXIS_TEXT = '#848e9c';
const BINANCE_CROSSHAIR = 'rgba(183, 189, 198, 0.45)';

const QUICK_INTERVALS = ['1m', '5m', '15m', '1h', '4h', '1d'];

const HEIGHT_PRESETS = [
  { id: 'S', label: 'S', px: 240 },
  { id: 'M', label: 'M', px: 320 },
  { id: 'L', label: 'L', px: 420 },
  { id: 'XL', label: 'XL', px: 520 },
];
const HEIGHT_STORAGE_KEY = 'trade_candlestick_height_v1';
const MIN_CHART_HEIGHT = 200;
const MAX_CHART_HEIGHT = 640;

// Bounded module-level LRU caches (zero memory when unused, eliminates redundant REST calls)
const KLINE_CACHE_MAX = 24;
const HISTORY_CHUNK_CACHE_MAX = 24;
const MAX_RETAINED_CANDLES = 1500;
const HISTORY_PAGE_LIMIT = 150;
const HISTORY_PREFETCH_EDGE = 18;
const LIVE_TTL_MS = 45_000;
const HIST_TTL_MS = 10 * 60_000;
const klineCache = new Map();
const historyChunkCache = new Map();

function getCachedKlines(key, ttlMs) {
  const entry = klineCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.ts > ttlMs) {
    klineCache.delete(key);
    return null;
  }
  klineCache.delete(key);
  klineCache.set(key, entry);
  return entry;
}

function setCachedKlines(key, data) {
  if (klineCache.has(key)) klineCache.delete(key);
  klineCache.set(key, { ...data, ts: Date.now() });
  while (klineCache.size > KLINE_CACHE_MAX) {
    const oldestKey = klineCache.keys().next().value;
    klineCache.delete(oldestKey);
  }
}

function getCachedHistoryChunk(key) {
  const entry = historyChunkCache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.ts > HIST_TTL_MS) {
    historyChunkCache.delete(key);
    return null;
  }
  historyChunkCache.delete(key);
  historyChunkCache.set(key, entry);
  return entry;
}

function setCachedHistoryChunk(key, data) {
  if (historyChunkCache.has(key)) historyChunkCache.delete(key);
  historyChunkCache.set(key, { ...data, ts: Date.now() });
  while (historyChunkCache.size > HISTORY_CHUNK_CACHE_MAX) {
    const oldestKey = historyChunkCache.keys().next().value;
    historyChunkCache.delete(oldestKey);
  }
}

function readStoredHeight(fallback = 320) {
  try {
    const raw = localStorage.getItem(HEIGHT_STORAGE_KEY);
    const num = Number(raw);
    if (Number.isFinite(num) && num >= MIN_CHART_HEIGHT && num <= MAX_CHART_HEIGHT) {
      return Math.round(num);
    }
  } catch {
    // ignore storage errors
  }
  return fallback;
}

function toTimestampMs(v) {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v;
  if (typeof v === 'string' && v.trim()) {
    const parsed = Date.parse(v);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

function formatAxisTime(ts, interval) {
  if (!Number.isFinite(ts)) return '';
  const d = new Date(ts);
  if (interval === '1d') {
    return `${d.getMonth() + 1}/${d.getDate()}`;
  }
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  if (interval === '4h' || interval === '1h') {
    return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
  }
  return `${hh}:${mm}`;
}

function formatFullKlineTime(ts) {
  if (!Number.isFinite(ts)) return '';
  const d = new Date(ts);
  const y = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const da = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${y}/${mo}/${da} ${hh}:${mm}`;
}

function formatPricePrecise(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return '—';
  const abs = Math.abs(n);
  if (abs >= 10000) return n.toFixed(1);
  if (abs >= 100) return n.toFixed(2);
  if (abs >= 1) return n.toFixed(4);
  if (abs >= 0.01) return n.toFixed(5);
  return n.toPrecision(4);
}

function formatCompactVolume(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return '0';
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(2)}K`;
  return n.toFixed(2);
}

function drawRoundedRect(ctx, x, y, w, h, r = 3) {
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, w, h, r);
  } else {
    ctx.rect(x, y, w, h);
  }
}

/**
 * Ultra-smooth, Binance-style On-Demand HiDPI Dual-Canvas Candlestick Chart.
 * - Strictly lazy-loaded & zero resources when closed.
 * - Dual-layer canvas: Base layer renders candles/indicators/markers; Overlay layer
 *   renders 60fps crosshair + axis price/time pills via RAF with ZERO React re-renders.
 * - Top-of-chart Binance Kline Stats Overlay (Time, O/H/L/C, Change %, Amplitude %, Vol
 *   + live hovered strategy indicator values) updates smoothly on cursor hover.
 */
export const TradeCandlestickChart = memo(function TradeCandlestickChart({
  symbol,
  interval: propInterval = null,
  trade = null,
  compareTrade = null,
  opp = null,
  strategyConfig = null,
  contextLabel = '',
  defaultHeight = 320,
  macdPattern = null,
  showDivConvDefault = false,
  onClose = null,
  className = '',
}) {
  const cleanSymbol = useMemo(
    () => String(symbol || trade?.symbol || opp?.symbol || '').trim().toUpperCase(),
    [symbol, trade?.symbol, opp?.symbol]
  );

  // Resolve full strategy config (variant + snapshot + explicit trade signals) so EVERY indicator used by the strategy renders
  const rawMergedConfig = useMemo(() => {
    let base = strategyConfig && typeof strategyConfig === 'object' ? strategyConfig : {};

    // If trade belongs to a strategy variant and only root config was supplied, resolve that variant's signals & params
    const tradeLabel = trade?.strategy_label;
    if (
      tradeLabel &&
      Array.isArray(base.strategy_variants) &&
      base.strategy_label !== tradeLabel
    ) {
      const matchedVariant = base.strategy_variants.find((v) => v?.strategy_label === tradeLabel);
      if (matchedVariant) {
        base = resolveStrategyConfig(base, matchedVariant);
      }
    }

    const snapCfg =
      trade?.entry_signal_snapshot?.config && typeof trade.entry_signal_snapshot.config === 'object'
        ? trade.entry_signal_snapshot.config
        : opp?.snapshotConfig && typeof opp.snapshotConfig === 'object'
          ? opp.snapshotConfig
          : null;

    const tradeCfg =
      trade?.strategy_config && typeof trade.strategy_config === 'object' ? trade.strategy_config : null;

    const merged = {
      ...base,
      ...(snapCfg || {}),
      ...(tradeCfg || {}),
      signal_params: {
        ...(base.signal_params || {}),
        ...(snapCfg?.signal_params || {}),
        ...(tradeCfg?.signal_params || {}),
      },
      signal_timeframes: {
        ...(base.signal_timeframes || {}),
        ...(snapCfg?.signal_timeframes || {}),
        ...(tradeCfg?.signal_timeframes || {}),
      },
    };

    // Supplement with any live/snapshot signal keys observed on the trade or opportunity
    const extraEntrySignals = [
      ...(Array.isArray(merged.enabled_signals) ? merged.enabled_signals : []),
      ...(Array.isArray(trade?.entry_signal_snapshot?.signalResult?.firedSignals)
        ? trade.entry_signal_snapshot.signalResult.firedSignals
        : []),
      ...Object.keys(trade?.entry_signal_snapshot?.signalResult?.details || {}),
      ...Object.keys(trade?.signal_details || {}),
      ...Object.keys(opp?.signalResult?.details || {}),
    ].filter(Boolean);

    const extraExitSignals = [
      ...(Array.isArray(merged.exit_signals) ? merged.exit_signals : []),
      ...Object.keys(trade?.exit_signals_status || {}),
      ...Object.keys(opp?.exitSnapshot?.exitSignalsStatus || {}),
    ].filter(Boolean);

    if (extraEntrySignals.length > 0) {
      merged.enabled_signals = Array.from(new Set(extraEntrySignals));
    }
    if (extraExitSignals.length > 0) {
      merged.exit_signals = Array.from(new Set(extraExitSignals));
    }

    return merged;
  }, [
    strategyConfig,
    trade?.strategy_label,
    trade?.strategy_config,
    trade?.entry_signal_snapshot,
    trade?.signal_details,
    trade?.exit_signals_status,
    opp?.snapshotConfig,
    opp?.signalResult?.details,
    opp?.exitSnapshot?.exitSignalsStatus,
  ]);

  const indicatorConfigSignature = useMemo(() => {
    try {
      return JSON.stringify({
        tf: rawMergedConfig.timeframe,
        si: rawMergedConfig.scan_interval,
        slb: rawMergedConfig.scan_lookback,
        stf: rawMergedConfig.signal_timeframe,
        ki: rawMergedConfig.kline_interval,
        sft: rawMergedConfig.signal_timeframes,
        as: rawMergedConfig.active_signals,
        es: rawMergedConfig.entry_signals,
        xs: rawMergedConfig.exit_signals,
        en: rawMergedConfig.enabled_signals,
        req: rawMergedConfig.required_signals,
        sp: rawMergedConfig.signal_params,
        htf: rawMergedConfig.htf_trend_enabled,
        hef: rawMergedConfig.htf_ema_fast_period,
        hes: rawMergedConfig.htf_ema_slow_period,
        st: rawMergedConfig.supertrend_enabled,
        stp: rawMergedConfig.supertrend_period,
        stm: rawMergedConfig.supertrend_multiplier,
        bb: rawMergedConfig.bollinger_enabled,
        vw: rawMergedConfig.vwap_enabled,
        ef: rawMergedConfig.ema_fast,
        esl: rawMergedConfig.ema_slow,
        ep: rawMergedConfig.ema_period,
        mp: rawMergedConfig.ma_period,
        mf: rawMergedConfig.macd_fast,
        ms: rawMergedConfig.macd_slow,
        msg: rawMergedConfig.macd_signal,
        mdm: rawMergedConfig.macd_div_mode,
        mdp: rawMergedConfig.macd_div_pivot_window,
        msce: rawMergedConfig.macd_impulse_second_candle_engulf,
        mfceo: rawMergedConfig.macd_impulse_first_candle_engulf_opposite,
        mfcea: rawMergedConfig.macd_impulse_first_candle_engulf_any,
        erf: rawMergedConfig.er_filter_enabled,
        erp: rawMergedConfig.er_filter_period,
        ert: rawMergedConfig.er_filter_min_threshold,
      });
    } catch {
      return '';
    }
  }, [rawMergedConfig]);

  const effectiveConfigRef = useRef(rawMergedConfig);
  const effectiveConfig = useMemo(() => {
    effectiveConfigRef.current = rawMergedConfig;
    return rawMergedConfig;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [indicatorConfigSignature]);

  const { strategyUsesDivConv, strategyUsesNoiseBand, strategyUsesEr } = useMemo(() => {
    const allSigs = [
      ...(Array.isArray(effectiveConfig.active_signals) ? effectiveConfig.active_signals : []),
      ...(Array.isArray(effectiveConfig.entry_signals) ? effectiveConfig.entry_signals : []),
      ...(Array.isArray(effectiveConfig.exit_signals) ? effectiveConfig.exit_signals : []),
      ...(Array.isArray(effectiveConfig.enabled_signals) ? effectiveConfig.enabled_signals : []),
      ...(Array.isArray(effectiveConfig.required_signals) ? effectiveConfig.required_signals : []),
    ];
    return {
      strategyUsesDivConv: allSigs.some((s) => /macd_(divergence|convergence)/i.test(String(s || ''))),
      strategyUsesNoiseBand: allSigs.some((s) => /^noise_band(_\d+)?$/i.test(String(s || ''))),
      strategyUsesEr:
        Boolean(effectiveConfig.er_filter_enabled) ||
        allSigs.some((s) => /^(efficiency_ratio|er_filter)(_\d+)?$/i.test(String(s || ''))),
    };
  }, [effectiveConfig]);

  const strategyExecutionInterval = useMemo(
    () => resolveChartIntervalForStrategy(effectiveConfig, trade),
    [effectiveConfig, trade]
  );

  const strategyDefaultInterval = useMemo(() => {
    const explicitProp = propInterval && INTERVAL_MS[String(propInterval).toLowerCase()]
      ? String(propInterval).toLowerCase()
      : null;
    return explicitProp || macdPattern?.interval || strategyExecutionInterval;
  }, [propInterval, macdPattern?.interval, strategyExecutionInterval]);

  const [interval, setIntervalState] = useState(strategyDefaultInterval);

  const visibleQuickIntervals = useMemo(() => {
    const set = new Set(QUICK_INTERVALS);
    if (strategyExecutionInterval && INTERVAL_MS[strategyExecutionInterval]) {
      set.add(strategyExecutionInterval);
    }
    if (interval && INTERVAL_MS[interval]) {
      set.add(interval);
    }
    return Array.from(set).sort((a, b) => (INTERVAL_MS[a] || 0) - (INTERVAL_MS[b] || 0));
  }, [strategyExecutionInterval, interval]);
  const [rawCandles, setRawCandles] = useState([]);
  const [source, setSource] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMoreHistory, setHasMoreHistory] = useState(true);
  const [historyNotice, setHistoryNotice] = useState(null);

  // Height customization (persisted) & responsive fullscreen mode
  const [chartHeight, setChartHeight] = useState(() => readStoredHeight(defaultHeight));
  const [isResizing, setIsResizing] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [fullscreenEntered, setFullscreenEntered] = useState(false);
  const [fullscreenBoxHeight, setFullscreenBoxHeight] = useState(() =>
    typeof window !== 'undefined' ? Math.max(320, window.innerHeight - 160) : 540
  );
  const activeChartHeight = isFullscreen ? fullscreenBoxHeight : chartHeight;

  // Clean visibility toggles
  const [disabledOverlays, setDisabledOverlays] = useState(() => ({}));
  const [showOscillator, setShowOscillator] = useState(true);
  const [showMarkers, setShowMarkers] = useState(true);
  const [showDivConv, setShowDivConv] = useState(
    () => Boolean(macdPattern || showDivConvDefault || strategyUsesDivConv)
  );
  const [noiseBandOverride, setNoiseBandOverride] = useState(null);
  const [erPaneOverride, setErPaneOverride] = useState(null);

  const showNoiseBand = noiseBandOverride !== null ? noiseBandOverride : strategyUsesNoiseBand;

  // Auto-enable Div/Conv overlay whenever user drills in from a ranked MACD Div/Conv symbol
  useEffect(() => {
    if (macdPattern) {
      setShowDivConv(true);
      setErPaneOverride(false);
      setShowOscillator(true);
      if (macdPattern.interval && INTERVAL_MS[macdPattern.interval]) {
        setIntervalState(macdPattern.interval);
      }
    }
  }, [macdPattern]);

  // Visible candle slice [start, end] (React coarse sync) + authoritative sub-pixel float viewport ref
  const [viewRange, setViewRange] = useState({ start: 0, end: 0 });
  const [containerWidth, setContainerWidth] = useState(0);

  // Dual-canvas & RAF refs (ZERO React state churn during cursor movement, panning, inertia, or touch gestures!)
  const containerRef = useRef(null);
  const baseCanvasRef = useRef(null);
  const overlayCanvasRef = useRef(null);
  const scaleRef = useRef(null);
  const viewRangeRef = useRef(viewRange);
  viewRangeRef.current = viewRange;
  const floatViewRef = useRef({ start: 0, span: 75 });
  const paintBaseRef = useRef(null);
  const viewRangeRafRef = useRef(0);
  const panRafRef = useRef(0);
  const inertiaRafRef = useRef(0);
  const zoomAnimRafRef = useRef(0);
  const velocitySamplesRef = useRef([]);
  const pendingViewRangeRef = useRef(null);
  const hoverStateRef = useRef({ active: false, idx: -1, x: 0, y: 0 });
  const rafIdRef = useRef(0);
  const dragRef = useRef({ active: false, startX: 0, origStart: 0, origSpan: 75, origSlotW: 8 });
  const loadingMoreRef = useRef(false);
  loadingMoreRef.current = loadingMore;
  const hasMoreHistoryRef = useRef(true);
  hasMoreHistoryRef.current = hasMoreHistory;
  const userNavigatedRef = useRef(false);
  const historyAbortRef = useRef(null);
  const historyInFlightKeyRef = useRef('');
  const historyCooldownUntilRef = useRef(0);
  const pendingResetKeyRef = useRef('');
  const appliedResetKeyRef = useRef('');
  const lastSeriesPairRef = useRef('');
  const touchGestureRef = useRef({
    mode: 'idle', // 'idle' | 'undecided' | 'pan' | 'pinch' | 'scroll' | 'crosshair'
    startX: 0,
    startY: 0,
    origStart: 0,
    origSpan: 75,
    origSlotW: 8,
    pinchStartDist: 0,
    pinchStartMidX: 0,
    pinchAnchorRatio: 0.5,
    holdTimer: 0,
    lastTapTs: 0,
  });
  const resizeRef = useRef({ active: false, startY: 0, startHeight: 320 });

  // Direct DOM refs for 60fps Binance top-of-chart OHLCV + Indicator stats overlay
  const statTimeRef = useRef(null);
  const statORef = useRef(null);
  const statHRef = useRef(null);
  const statLRef = useRef(null);
  const statCRef = useRef(null);
  const statChgRef = useRef(null);
  const statAmpRef = useRef(null);
  const statVolRef = useRef(null);
  const indValRefs = useRef(new Map());
  const oscValRef = useRef(null);

  useEffect(() => {
    setIntervalState(strategyDefaultInterval);
  }, [cleanSymbol, strategyDefaultInterval]);

  // Extract strictly primitive window parameters so live WebSocket ticks NEVER abort/restart kline fetches!
  const rawExitTs = toTimestampMs(trade?.exit_ts_ms ?? trade?.exit_ts ?? trade?.closed_at);
  const rawEntryTs = toTimestampMs(trade?.entry_ts_ms ?? trade?.entry_ts ?? trade?.created_at);
  const cmpExitTs = toTimestampMs(compareTrade?.exit_ts ?? compareTrade?.exit_ts_ms);
  const cmpEntryTs = toTimestampMs(compareTrade?.entry_ts ?? compareTrade?.entry_ts_ms);
  const exitTs = rawExitTs && cmpExitTs ? Math.max(rawExitTs, cmpExitTs) : (rawExitTs || cmpExitTs);
  const entryTs = rawEntryTs && cmpEntryTs ? Math.min(rawEntryTs, cmpEntryTs) : (rawEntryTs || cmpEntryTs);
  const isSnapshot = Boolean(!trade && opp?.is_snapshot);
  const snapTs = isSnapshot ? toTimestampMs(opp?.snapshot_ts ?? opp?.ts ?? opp?.timestamp) : null;
  const isHistorical = Boolean(exitTs) || Boolean(isSnapshot && snapTs);

  const stepMs = INTERVAL_MS[interval] || 900_000;
  const endTime = exitTs
    ? exitTs + 15 * stepMs
    : isSnapshot && snapTs
      ? snapTs + 12 * stepMs
      : undefined;

  const fetchLimit =
    entryTs && exitTs && exitTs > entryTs
      ? Math.min(220, Math.max(100, Math.ceil((exitTs - entryTs) / stepMs) + 45))
      : 120;

  // Keep latest anchor/live price in a ref so it never retriggers REST fetches
  const livePriceCandidate = Number(
    trade?.exit_price ??
      trade?.current_price ??
      trade?.mark_price ??
      trade?.entry_price ??
      opp?.price ??
      opp?.current_price ??
      macdPattern?.price ??
      0
  );
  const anchorPriceRef = useRef(undefined);
  anchorPriceRef.current =
    Number.isFinite(livePriceCandidate) && livePriceCandidate > 0 ? livePriceCandidate : undefined;

  const seriesSessionKey = `${cleanSymbol}|${interval}|${endTime || 'live'}|${fetchLimit}|${refreshTick}`;
  const seriesSessionKeyRef = useRef(seriesSessionKey);
  seriesSessionKeyRef.current = seriesSessionKey;

  // On-demand kline fetch with bounded LRU cache & AbortController (strictly primitive deps — ZERO tick loops!)
  useEffect(() => {
    historyAbortRef.current?.abort();
    historyAbortRef.current = null;
    historyInFlightKeyRef.current = '';
    historyCooldownUntilRef.current = 0;
    userNavigatedRef.current = false;
    pendingViewRangeRef.current = null;
    velocitySamplesRef.current = [];
    if (inertiaRafRef.current) {
      cancelAnimationFrame(inertiaRafRef.current);
      inertiaRafRef.current = 0;
    }
    if (zoomAnimRafRef.current) {
      cancelAnimationFrame(zoomAnimRafRef.current);
      zoomAnimRafRef.current = 0;
    }
    if (panRafRef.current) {
      cancelAnimationFrame(panRafRef.current);
      panRafRef.current = 0;
    }
    if (viewRangeRafRef.current) {
      cancelAnimationFrame(viewRangeRafRef.current);
      viewRangeRafRef.current = 0;
    }
    setLoadingMore(false);
    setHasMoreHistory(true);
    setHistoryNotice(null);

    if (!cleanSymbol || cleanSymbol === '---') {
      lastSeriesPairRef.current = '';
      setRawCandles([]);
      setLoading(false);
      return undefined;
    }

    const pairKey = `${cleanSymbol}|${interval}|${endTime || 'live'}`;
    const isPairChange = lastSeriesPairRef.current !== pairKey;
    lastSeriesPairRef.current = pairKey;

    const bucketEnd = endTime ? Math.floor(endTime / 60_000) : 'live';
    const cacheKey = `${cleanSymbol}|${interval}|${fetchLimit}|${bucketEnd}`;
    const ttl = isHistorical ? HIST_TTL_MS : LIVE_TTL_MS;

    if (refreshTick === 0) {
      const cached = getCachedKlines(cacheKey, ttl);
      if (cached && Array.isArray(cached.candles) && cached.candles.length > 0) {
        pendingResetKeyRef.current = seriesSessionKey;
        appliedResetKeyRef.current = '';
        setRawCandles(cached.candles);
        setSource(cached.source || 'cache');
        setHasMoreHistory(cached.hasMore !== false);
        setLoading(false);
        setError(null);
        return undefined;
      }
    }

    if (isPairChange) {
      setRawCandles([]);
    }

    const controller = new AbortController();
    let active = true;
    setLoading(true);
    setError(null);

    const anchorHint = anchorPriceRef.current;

    sessionAPI
      .getKlines(
        {
          symbol: cleanSymbol,
          interval,
          limit: fetchLimit,
          ...(endTime ? { endTime } : {}),
          ...(anchorHint ? { anchorPrice: anchorHint } : {}),
        },
        { signal: controller.signal }
      )
      .then((res) => {
        if (!active) return;
        // Unwrap Axios response envelope cleanly (res.data) while supporting direct payloads
        const payload = res?.data && typeof res.data === 'object' ? res.data : res;
        const list = Array.isArray(payload?.candles) ? payload.candles : [];
        const hasMore = payload?.hasMore !== false;
        if (list.length > 0) {
          setCachedKlines(cacheKey, { candles: list, source: payload?.source || 'cache', hasMore });
        }
        pendingResetKeyRef.current = seriesSessionKey;
        appliedResetKeyRef.current = '';
        setHasMoreHistory(hasMore);
        setRawCandles(list);
        setSource(payload?.source || 'cache');
        setLoading(false);
      })
      .catch((err) => {
        if (
          !active ||
          err?.name === 'AbortError' ||
          err?.name === 'CanceledError' ||
          err?.code === 'ERR_CANCELED'
        ) {
          return;
        }
        setError(err?.response?.data?.message || err?.response?.data?.error || err?.message || 'Unable to load candles');
        setLoading(false);
      });

    return () => {
      active = false;
      controller.abort();
      historyAbortRef.current?.abort();
    };
  }, [cleanSymbol, interval, isHistorical, endTime, fetchLimit, refreshTick, seriesSessionKey]);

  // Smooth zero-network live last-candle tick sync (keeps rightmost candle moving like Binance without refetching)
  const liveTickPrice = !isHistorical
    ? Number(trade?.current_price ?? trade?.mark_price ?? opp?.price ?? opp?.current_price ?? 0)
    : 0;

  const candles = useMemo(() => {
    if (
      isHistorical ||
      rawCandles.length === 0 ||
      !Number.isFinite(liveTickPrice) ||
      liveTickPrice <= 0
    ) {
      return rawCandles;
    }
    const last = rawCandles[rawCandles.length - 1];
    if (!last || last.close === liveTickPrice) return rawCandles;
    // Ignore stale/mismatched prices that deviate >25% from the candle close
    if (last.close > 0 && Math.abs(liveTickPrice - last.close) / last.close > 0.25) {
      return rawCandles;
    }
    const next = rawCandles.slice();
    next[next.length - 1] = {
      ...last,
      close: liveTickPrice,
      high: Math.max(last.high, liveTickPrice),
      low: Math.min(last.low, liveTickPrice),
    };
    return next;
  }, [rawCandles, isHistorical, liveTickPrice]);

  // O(N) indicator math for ONLY the strategy's configured indicators
  const baseIndicators = useMemo(
    () => computeCandlestickIndicators(candles, effectiveConfig),
    [candles, effectiveConfig]
  );

  const showErPane =
    erPaneOverride !== null
      ? erPaneOverride
      : Boolean(!showDivConv && baseIndicators.oscillator?.type === 'efficiency_ratio');

  // On-demand Noise Band overlay, ER sub-pane, and MACD Div/Conv pattern (ZERO cost when off!)
  const { indicators, activeDivConvPattern } = useMemo(() => {
    const sp = effectiveConfig?.signal_params || {};

    // 1. Resolve overlays (auto-include or on-demand Noise Band)
    let overlays = baseIndicators.overlays;
    const hasBaseNoiseBand = overlays.some((ov) => ov.type === 'noise_band');
    if (showNoiseBand && !hasBaseNoiseBand && candles.length >= 6) {
      const lookback = Math.max(3, Math.min(100, Math.floor(Number(sp.noise_band_lookback ?? 14) || 14)));
      const multiplier = Math.max(0.2, Math.min(5.0, Number(sp.noise_band_multiplier ?? 1.0) || 1.0));
      const anchor = String(sp.noise_band_anchor || 'day_open');
      const volMethod = String(sp.noise_band_vol_method || 'avg_abs_move');
      overlays = [
        ...overlays,
        {
          id: `nb-${lookback}-${multiplier}-${anchor}`,
          type: 'noise_band',
          lookback,
          multiplier,
          anchor,
          volMethod,
          label: `Noise Band (${lookback}×${multiplier.toFixed(1)})`,
          color: '#22d3ee',
          ...computeNoiseBandSeries(candles, { anchor, lookback, multiplier, volMethod }),
        },
      ];
    } else if (!showNoiseBand && hasBaseNoiseBand) {
      overlays = overlays.filter((ov) => ov.type !== 'noise_band');
    }

    // 2. Resolve oscillator sub-pane (Div/Conv MACD > explicit ER > strategy default)
    if (showDivConv && candles.length >= 28) {
      const fast = Number(sp.macd_fast ?? effectiveConfig?.macd_fast ?? 12) || 12;
      const slow = Number(sp.macd_slow ?? effectiveConfig?.macd_slow ?? 26) || 26;
      const sig = Number(sp.macd_signal ?? effectiveConfig?.macd_signal ?? 9) || 9;

      const macdOsc =
        baseIndicators.oscillator?.type === 'macd'
          ? baseIndicators.oscillator
          : {
              id: `macd-${fast}-${slow}-${sig}`,
              type: 'macd',
              fast,
              slow,
              signal: sig,
              label: `MACD (${fast},${slow},${sig})`,
              ...computeMACD(candles.map((c) => Number(c.close)), fast, slow, sig),
            };

      let resolvedPattern = null;

      // Prefer passed-in ranked pattern when symbol + interval align cleanly onto loaded candles
      if (
        macdPattern &&
        macdPattern.pivot1 &&
        macdPattern.pivot2 &&
        (!macdPattern.symbol || String(macdPattern.symbol).toUpperCase() === cleanSymbol) &&
        (!macdPattern.interval || macdPattern.interval === interval)
      ) {
        const p1Idx = findNearestCandleIndex(candles, macdPattern.pivot1.time);
        const p2Idx = findNearestCandleIndex(candles, macdPattern.pivot2.time);
        if (p1Idx >= 0 && p2Idx > p1Idx && p2Idx < candles.length) {
          const m1 = macdOsc.macdLine[p1Idx];
          const m2 = macdOsc.macdLine[p2Idx];
          resolvedPattern = {
            ...macdPattern,
            pivot1: {
              ...macdPattern.pivot1,
              index: p1Idx,
              price: Number.isFinite(macdPattern.pivot1.price)
                ? macdPattern.pivot1.price
                : macdPattern.direction === 'LONG'
                  ? candles[p1Idx].low
                  : candles[p1Idx].high,
              macd: Number.isFinite(m1) ? m1 : macdPattern.pivot1.macd,
            },
            pivot2: {
              ...macdPattern.pivot2,
              index: p2Idx,
              price: Number.isFinite(macdPattern.pivot2.price)
                ? macdPattern.pivot2.price
                : macdPattern.direction === 'LONG'
                  ? candles[p2Idx].low
                  : candles[p2Idx].high,
              macd: Number.isFinite(m2) ? m2 : macdPattern.pivot2.macd,
            },
          };
        }
      }

      if (!resolvedPattern) {
        const closedCount = !isHistorical && candles.length > 34 ? candles.length - 1 : candles.length;
        const evalCandles = candles.slice(0, closedCount);
        resolvedPattern = detectMacdDivConvPattern(
          evalCandles,
          {
            macdLine: macdOsc.macdLine.slice(0, closedCount),
            signalLine: macdOsc.signalLine.slice(0, closedCount),
            histogram: macdOsc.histogram.slice(0, closedCount),
          },
          {
            mode: sp.macd_div_mode || effectiveConfig?.macd_div_mode || 'all',
            pivotWindow: Number(sp.macd_div_pivot_window ?? effectiveConfig?.macd_div_pivot_window ?? 3) || 3,
            preferredSide: 'BOTH',
          }
        );
      }

      return {
        indicators: {
          overlays,
          oscillator: macdOsc,
        },
        activeDivConvPattern: resolvedPattern,
      };
    }

    let oscillator = baseIndicators.oscillator;
    if (showErPane && candles.length >= 4) {
      if (oscillator?.type !== 'efficiency_ratio') {
        const erPeriod = Math.max(
          2,
          Math.min(
            100,
            Math.floor(
              Number(baseIndicators.erSpec?.period ?? effectiveConfig?.er_filter_period ?? sp.er_period ?? 10) || 10
            )
          )
        );
        const rawThr = Number(
          baseIndicators.erSpec?.threshold ?? effectiveConfig?.er_filter_min_threshold ?? sp.er_min_threshold ?? 0.30
        );
        const erThreshold = Math.max(0.05, Math.min(0.95, Number.isFinite(rawThr) && rawThr > 0 ? rawThr : 0.30));
        const erHystEnabled = Boolean(baseIndicators.erSpec?.hysteresisEnabled ?? effectiveConfig?.er_hysteresis_enabled);
        const rawDisThr = Number(
          baseIndicators.erSpec?.disableThreshold ?? effectiveConfig?.er_hysteresis_disable_threshold ?? Math.max(0.05, Number((erThreshold - 0.10).toFixed(2)))
        );
        const erDisableThr = Math.max(0.05, Math.min(erThreshold - 0.01, Number.isFinite(rawDisThr) ? rawDisThr : Math.max(0.05, erThreshold - 0.10)));
        oscillator = {
          id: `er-${erPeriod}`,
          type: 'efficiency_ratio',
          period: erPeriod,
          threshold: erThreshold,
          hysteresisEnabled: erHystEnabled,
          disableThreshold: erDisableThr,
          label: erHystEnabled
            ? `ER (${erPeriod}) ${erDisableThr.toFixed(2)}–${erThreshold.toFixed(2)}`
            : `ER (${erPeriod}) ≥${erThreshold.toFixed(2)}`,
          ...computeEfficiencyRatioSeries(candles.map((c) => Number(c.close)), erPeriod),
        };
      } else if (baseIndicators.erSpec?.hysteresisEnabled && !oscillator.hysteresisEnabled) {
        oscillator = {
          ...oscillator,
          hysteresisEnabled: true,
          disableThreshold: baseIndicators.erSpec.disableThreshold,
        };
      }
    } else if (!showErPane && oscillator?.type === 'efficiency_ratio') {
      oscillator = null;
    }

    return {
      indicators: {
        overlays,
        oscillator,
      },
      activeDivConvPattern: null,
    };
  }, [showDivConv, showNoiseBand, showErPane, candles, baseIndicators, effectiveConfig, macdPattern, cleanSymbol, interval, isHistorical]);

  // Clean trade/snapshot price levels & directional markers (keyed on stable primitives, not volatile refs)
  const markers = useMemo(
    () => {
      const built = buildTradeChartMarkers({ trade, opp, candles, compareTrade });
      return {
        ...built,
        sortedLevels: [...built.levels].sort((a, b) => b.price - a.price),
      };
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [
      candles,
      trade?.id,
      trade?.direction,
      trade?.side,
      trade?.entry_price,
      trade?.exit_price,
      trade?.current_sl,
      trade?.sl_price,
      trade?.sl,
      trade?.initial_sl,
      trade?.tp_price,
      trade?.tp,
      trade?.pnl,
      trade?.exit_reason,
      compareTrade?.status,
      compareTrade?.label,
      compareTrade?.direction,
      compareTrade?.entry_price,
      compareTrade?.exit_price,
      compareTrade?.sl_price,
      compareTrade?.tp_price,
      cmpEntryTs,
      cmpExitTs,
      entryTs,
      exitTs,
      isSnapshot,
      snapTs,
      opp?.direction,
      opp?.sl_price,
      opp?.tp_price,
      opp?.signal_triggered,
    ]
  );

  const computeDefaultRange = useCallback((list, pinList) => {
    const n = list.length;
    if (n === 0) return { start: 0, end: 0 };
    if (n <= 75) return { start: 0, end: n - 1 };

    const pinIndices = (pinList || [])
      .map((p) => p.index)
      .filter((idx) => Number.isInteger(idx) && idx >= 0 && idx < n);

    if (pinIndices.length > 0) {
      const minPin = Math.min(...pinIndices);
      const maxPin = Math.max(...pinIndices);
      const span = maxPin - minPin + 1;
      const desired = Math.min(n, Math.max(68, span + 32));
      const padRight = Math.max(10, Math.round((desired - span) * 0.35));
      let end = Math.min(n - 1, maxPin + padRight);
      let start = Math.max(0, end - desired + 1);
      end = Math.min(n - 1, start + desired - 1);
      return { start, end };
    }

    return { start: Math.max(0, n - 75), end: n - 1 };
  }, []);

  const markersPinsRef = useRef(markers.pins);
  markersPinsRef.current = markers.pins;
  const rawCandlesRef = useRef(rawCandles);
  rawCandlesRef.current = rawCandles;

  const stopInertia = useCallback(() => {
    if (inertiaRafRef.current) {
      cancelAnimationFrame(inertiaRafRef.current);
      inertiaRafRef.current = 0;
    }
  }, []);

  const stopZoomAnim = useCallback(() => {
    if (zoomAnimRafRef.current) {
      cancelAnimationFrame(zoomAnimRafRef.current);
      zoomAnimRafRef.current = 0;
    }
  }, []);

  // Reset pan/zoom ONLY for primary dataset loads (NEVER on historical prepends or live tick updates)
  useEffect(() => {
    if (rawCandles.length === 0) {
      stopInertia();
      stopZoomAnim();
      floatViewRef.current = { start: 0, span: 0 };
      setViewRange({ start: 0, end: 0 });
      hoverStateRef.current = { active: false, idx: -1, x: 0, y: 0 };
      return;
    }
    if (
      pendingResetKeyRef.current === seriesSessionKey &&
      appliedResetKeyRef.current !== seriesSessionKey
    ) {
      appliedResetKeyRef.current = seriesSessionKey;
      stopInertia();
      stopZoomAnim();
      const next = computeDefaultRange(rawCandles, markersPinsRef.current);
      floatViewRef.current = {
        start: next.start,
        span: Math.max(1, next.end - next.start + 1),
      };
      setViewRange(next);
      hoverStateRef.current = { active: false, idx: -1, x: 0, y: 0 };
    }
  }, [rawCandles, seriesSessionKey, computeDefaultRange, stopInertia, stopZoomAnim]);

  // Smooth RAF-coalesced viewRange updater so 120Hz trackpad/drag/pinch never queues redundant renders
  const commitViewRange = useCallback((nextOrUpdater) => {
    const base = pendingViewRangeRef.current || viewRangeRef.current;
    const computed = typeof nextOrUpdater === 'function' ? nextOrUpdater(base) : nextOrUpdater;
    if (!computed) return;
    if (computed.start === base.start && computed.end === base.end) return;
    pendingViewRangeRef.current = computed;
    if (viewRangeRafRef.current) return;
    viewRangeRafRef.current = requestAnimationFrame(() => {
      viewRangeRafRef.current = 0;
      const next = pendingViewRangeRef.current;
      pendingViewRangeRef.current = null;
      if (!next) return;
      setViewRange((prev) =>
        prev.start === next.start && prev.end === next.end ? prev : next
      );
    });
  }, []);

  // Imperative RAF base canvas paint trigger (60/120fps scrolling & inertia without React render latency)
  const schedulePanRender = useCallback(() => {
    if (panRafRef.current) return;
    panRafRef.current = requestAnimationFrame(() => {
      panRafRef.current = 0;
      paintBaseRef.current?.();
    });
  }, []);

  const applyFloatViewport = useCallback(
    (nextFloat, totalBars) => {
      const n = Number(totalBars) || 0;
      if (n <= 0) return null;
      const clamped = clampFloatViewport({
        start: nextFloat.start,
        span: nextFloat.span,
        totalBars: n,
        minSpan: 12,
      });
      const prevFloat = floatViewRef.current;
      if (
        Math.abs(clamped.start - prevFloat.start) < 1e-5 &&
        Math.abs(clamped.span - prevFloat.span) < 1e-5
      ) {
        return clamped;
      }
      floatViewRef.current = clamped;

      if (userNavigatedRef.current) {
        const prefetchEdge = Math.min(HISTORY_PREFETCH_EDGE, Math.max(6, Math.round(clamped.span * 0.25)));
        if (clamped.start <= prefetchEdge) {
          loadOlderCandlesRef.current?.();
        }
      }

      schedulePanRender();
      commitViewRange({
        start: Math.max(0, Math.floor(clamped.start)),
        end: Math.max(0, Math.min(n - 1, Math.ceil(clamped.start + clamped.span - 1))),
      });
      return clamped;
    },
    [schedulePanRender, commitViewRange]
  );

  // Auto-fade transient history boundary notices
  useEffect(() => {
    if (!historyNotice) return undefined;
    const timer = window.setTimeout(() => setHistoryNotice(null), 3200);
    return () => clearTimeout(timer);
  }, [historyNotice]);

  // On-demand historical left-scroll pagination with deduplication, bounded memory, and zero visual jump
  const loadOlderCandles = useCallback(() => {
    if (!cleanSymbol || cleanSymbol === '---') return;
    if (loadingMoreRef.current || !hasMoreHistoryRef.current) return;
    const currentList = rawCandlesRef.current;
    if (!Array.isArray(currentList) || currentList.length === 0) return;
    if (currentList.length >= MAX_RETAINED_CANDLES) {
      setHasMoreHistory(false);
      setHistoryNotice(`Loaded max ${MAX_RETAINED_CANDLES.toLocaleString()} bars`);
      return;
    }
    if (Date.now() < historyCooldownUntilRef.current) return;

    const earliestTime = Number(currentList[0]?.time);
    if (!Number.isFinite(earliestTime) || earliestTime <= 0) return;
    const cursorEndTime = earliestTime - 1;
    const reqSessionKey = seriesSessionKeyRef.current;
    const reqKey = `${cleanSymbol}|${interval}|${cursorEndTime}`;
    if (historyInFlightKeyRef.current === reqKey) return;

    const applyOlderBatch = (olderList, batchHasMore, rateLimited = false) => {
      if (seriesSessionKeyRef.current !== reqSessionKey) return;
      if (rateLimited) {
        historyCooldownUntilRef.current = Date.now() + 4000;
        setHistoryNotice('Rate limit pause — try again shortly');
        return;
      }

      const prevRaw = rawCandlesRef.current;
      const { candles: merged, addedCount, reachedCap } = mergePrependCandles(
        olderList,
        prevRaw,
        MAX_RETAINED_CANDLES
      );

      if (addedCount > 0) {
        floatViewRef.current = {
          start: floatViewRef.current.start + addedCount,
          span: floatViewRef.current.span,
        };
        viewRangeRef.current = {
          start: viewRangeRef.current.start + addedCount,
          end: viewRangeRef.current.end + addedCount,
        };
        if (pendingViewRangeRef.current) {
          pendingViewRangeRef.current = {
            start: pendingViewRangeRef.current.start + addedCount,
            end: pendingViewRangeRef.current.end + addedCount,
          };
        }
        if (dragRef.current.active) {
          dragRef.current.origStart += addedCount;
        }
        if (touchGestureRef.current.mode === 'pan' || touchGestureRef.current.mode === 'pinch') {
          touchGestureRef.current.origStart += addedCount;
        }
        if (hoverStateRef.current.active && hoverStateRef.current.idx >= 0) {
          hoverStateRef.current.idx += addedCount;
        }
        setRawCandles(merged);
        setViewRange((prev) => ({
          start: Math.max(0, prev.start + addedCount),
          end: Math.min(merged.length - 1, prev.end + addedCount),
        }));
      }

      if (reachedCap) {
        setHasMoreHistory(false);
        setHistoryNotice(`Loaded max ${MAX_RETAINED_CANDLES.toLocaleString()} bars`);
      } else if (batchHasMore === false || addedCount === 0) {
        setHasMoreHistory(false);
        setHistoryNotice('Start of available history');
      } else {
        historyCooldownUntilRef.current = Date.now() + 350;
        setHasMoreHistory(true);
      }
    };

    const cachedChunk = getCachedHistoryChunk(reqKey);
    if (cachedChunk) {
      applyOlderBatch(cachedChunk.candles, cachedChunk.hasMore, false);
      return;
    }

    historyAbortRef.current?.abort();
    const controller = new AbortController();
    historyAbortRef.current = controller;
    historyInFlightKeyRef.current = reqKey;
    setLoadingMore(true);
    setHistoryNotice(null);

    sessionAPI
      .getKlines(
        {
          symbol: cleanSymbol,
          interval,
          limit: HISTORY_PAGE_LIMIT,
          endTime: cursorEndTime,
        },
        { signal: controller.signal }
      )
      .then((res) => {
        if (controller.signal.aborted || seriesSessionKeyRef.current !== reqSessionKey) return;
        const payload = res?.data && typeof res.data === 'object' ? res.data : res;
        const olderList = Array.isArray(payload?.candles) ? payload.candles : [];
        const more =
          payload?.hasMore !== undefined
            ? Boolean(payload.hasMore)
            : olderList.length >= HISTORY_PAGE_LIMIT - 2;
        const rateLimited = Boolean(payload?.rateLimited);
        if (!rateLimited) {
          setCachedHistoryChunk(reqKey, { candles: olderList, hasMore: more });
        }
        applyOlderBatch(olderList, more, rateLimited);
      })
      .catch((err) => {
        if (
          controller.signal.aborted ||
          err?.name === 'AbortError' ||
          err?.name === 'CanceledError' ||
          err?.code === 'ERR_CANCELED'
        ) {
          return;
        }
        historyCooldownUntilRef.current = Date.now() + 2500;
        setHistoryNotice('Unable to load earlier candles');
      })
      .finally(() => {
        if (historyInFlightKeyRef.current === reqKey) {
          historyInFlightKeyRef.current = '';
        }
        if (seriesSessionKeyRef.current === reqSessionKey) {
          setLoadingMore(false);
        }
      });
  }, [cleanSymbol, interval]);

  const loadOlderCandlesRef = useRef(loadOlderCandles);
  loadOlderCandlesRef.current = loadOlderCandles;

  // Prefetch older candles seamlessly whenever user pans/zooms near the left edge
  useEffect(() => {
    if (!userNavigatedRef.current) return;
    if (loading || loadingMore || !hasMoreHistory) return;
    const n = rawCandles.length;
    if (n === 0 || n >= MAX_RETAINED_CANDLES) return;
    const fv = floatViewRef.current;
    const visCount = Math.max(1, fv.span || viewRange.end - viewRange.start + 1);
    const prefetchEdge = Math.min(HISTORY_PREFETCH_EDGE, Math.max(6, Math.round(visCount * 0.25)));
    if (Math.min(fv.start, viewRange.start) <= prefetchEdge) {
      loadOlderCandles();
    }
  }, [viewRange.start, viewRange.end, rawCandles.length, loading, loadingMore, hasMoreHistory, loadOlderCandles]);

  // Smooth fullscreen open entrance transition
  useEffect(() => {
    if (!isFullscreen) {
      setFullscreenEntered(false);
      return undefined;
    }
    const id = requestAnimationFrame(() => setFullscreenEntered(true));
    return () => cancelAnimationFrame(id);
  }, [isFullscreen]);

  // Observe container width & live fullscreen viewport height using unscaled layout dimensions
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return undefined;
    const measure = () => {
      const w = Math.floor(el.clientWidth || el.getBoundingClientRect().width || 0);
      const h = Math.floor(el.clientHeight || el.getBoundingClientRect().height || 0);
      if (w > 0) setContainerWidth((prev) => (prev === w ? prev : w));
      if (isFullscreen && h >= MIN_CHART_HEIGHT) {
        setFullscreenBoxHeight((prev) => (prev === h ? prev : h));
      }
    };
    measure();
    const rafId = requestAnimationFrame(measure);
    window.addEventListener('resize', measure);
    if (typeof ResizeObserver === 'undefined') {
      return () => {
        cancelAnimationFrame(rafId);
        window.removeEventListener('resize', measure);
      };
    }
    const ro = new ResizeObserver((entries) => {
      const cr = entries?.[0]?.contentRect;
      if (cr && cr.width > 0) {
        const w = Math.floor(cr.width);
        const h = Math.floor(cr.height);
        setContainerWidth((prev) => (prev === w ? prev : w));
        if (isFullscreen && h >= MIN_CHART_HEIGHT) {
          setFullscreenBoxHeight((prev) => (prev === h ? prev : h));
        }
      } else {
        measure();
      }
    });
    ro.observe(el);
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', measure);
      ro.disconnect();
    };
  }, [isFullscreen, fullscreenEntered]);

  const updateHeight = useCallback((nextPx) => {
    const clamped = Math.max(MIN_CHART_HEIGHT, Math.min(MAX_CHART_HEIGHT, Math.round(nextPx)));
    setChartHeight(clamped);
    try {
      localStorage.setItem(HEIGHT_STORAGE_KEY, String(clamped));
    } catch {
      // ignore
    }
  }, []);

  // Bottom drag-resize handle
  const handleResizeStart = useCallback(
    (e) => {
      e.preventDefault();
      const clientY = e.touches ? e.touches[0].clientY : e.clientY;
      resizeRef.current = { active: true, startY: clientY, startHeight: chartHeight };
      setIsResizing(true);

      const onMove = (ev) => {
        if (!resizeRef.current.active) return;
        const y = ev.touches ? ev.touches[0].clientY : ev.clientY;
        const delta = y - resizeRef.current.startY;
        const clamped = Math.max(
          MIN_CHART_HEIGHT,
          Math.min(MAX_CHART_HEIGHT, Math.round(resizeRef.current.startHeight + delta))
        );
        setChartHeight(clamped);
      };

      const onUp = () => {
        if (!resizeRef.current.active) return;
        resizeRef.current.active = false;
        setIsResizing(false);
        setChartHeight((curr) => {
          try {
            localStorage.setItem(HEIGHT_STORAGE_KEY, String(curr));
          } catch {
            // ignore
          }
          return curr;
        });
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        window.removeEventListener('touchmove', onMove);
        window.removeEventListener('touchend', onUp);
      };

      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
      window.addEventListener('touchmove', onMove, { passive: true });
      window.addEventListener('touchend', onUp);
    },
    [chartHeight]
  );

  const handleZoom = useCallback(
    (factor, anchorRatioOverride = null, animate = false) => {
      const n = candles.length;
      if (n < 10) return;
      userNavigatedRef.current = true;
      stopInertia();
      stopZoomAnim();

      const cur = clampFloatViewport({
        start: floatViewRef.current.start,
        span: floatViewRef.current.span || Math.max(12, viewRangeRef.current.end - viewRangeRef.current.start + 1),
        totalBars: n,
        minSpan: 12,
      });

      let anchorRatio = 0.5;
      if (typeof anchorRatioOverride === 'number' && Number.isFinite(anchorRatioOverride)) {
        if (anchorRatioOverride >= 0 && anchorRatioOverride <= 1) {
          anchorRatio = anchorRatioOverride;
        } else {
          const sc = scaleRef.current;
          const totalSlots = cur.span + computeRightPadBars(cur.span);
          anchorRatio = sc
            ? Math.max(0, Math.min(1, (anchorRatioOverride - cur.start + 0.5) / Math.max(1, totalSlots)))
            : 0.5;
        }
      } else if (hoverStateRef.current.active && scaleRef.current?.plotW > 0) {
        const sc = scaleRef.current;
        anchorRatio = Math.max(0, Math.min(1, (hoverStateRef.current.x - sc.padLeft) / sc.plotW));
      }

      const targetSpan = Math.max(12, Math.min(n, cur.span * factor));

      if (!animate) {
        const nextFloat = computeAnchoredFloatZoom({
          currentStart: cur.start,
          currentSpan: cur.span,
          nextSpan: targetSpan,
          anchorRatio,
          totalBars: n,
          minSpan: 12,
        });
        applyFloatViewport(nextFloat, n);
        return;
      }

      const startSpan = cur.span;
      const startTime = performance.now();
      const durationMs = 140;
      const step = (now) => {
        const t = Math.min(1, (now - startTime) / durationMs);
        const eased = 1 - Math.pow(1 - t, 3);
        const interpSpan = startSpan + (targetSpan - startSpan) * eased;
        const latestCur = floatViewRef.current;
        const nextFloat = computeAnchoredFloatZoom({
          currentStart: latestCur.start,
          currentSpan: latestCur.span,
          nextSpan: interpSpan,
          anchorRatio,
          totalBars: candlesLenRef.current,
          minSpan: 12,
        });
        applyFloatViewport(nextFloat, candlesLenRef.current);
        if (t < 1) {
          zoomAnimRafRef.current = requestAnimationFrame(step);
        } else {
          zoomAnimRafRef.current = 0;
        }
      };
      zoomAnimRafRef.current = requestAnimationFrame(step);
    },
    [candles.length, applyFloatViewport, stopInertia, stopZoomAnim]
  );

  const handleResetView = useCallback(() => {
    userNavigatedRef.current = false;
    stopInertia();
    stopZoomAnim();
    pendingViewRangeRef.current = null;
    if (viewRangeRafRef.current) {
      cancelAnimationFrame(viewRangeRafRef.current);
      viewRangeRafRef.current = 0;
    }
    const next = computeDefaultRange(candles, markers.pins);
    floatViewRef.current = {
      start: next.start,
      span: Math.max(1, next.end - next.start + 1),
    };
    setViewRange(next);
    schedulePanRender();
  }, [candles, markers.pins, computeDefaultRange, stopInertia, stopZoomAnim, schedulePanRender]);

  const hasOscillator = Boolean(indicators.oscillator && showOscillator);

  // Plot geometry: generous all-around breathing room (stats & indicators sit in their own header band above canvas)
  const layout = useMemo(() => {
    const padLeft = containerWidth < 460 ? 12 : 16;
    const padRight = containerWidth < 460 ? 60 : 72;
    const padTop = 18;
    const padBottom = 26;
    const oscGap = hasOscillator ? 14 : 0;
    const oscHeight = hasOscillator ? Math.max(48, Math.min(96, Math.round(activeChartHeight * 0.22))) : 0;
    const plotW = Math.max(80, containerWidth - padLeft - padRight);
    const priceH = Math.max(90, activeChartHeight - padTop - padBottom - oscGap - oscHeight);
    const oscTop = padTop + priceH + oscGap;
    return { padLeft, padRight, padTop, padBottom, plotW, priceH, oscTop, oscHeight };
  }, [containerWidth, activeChartHeight, hasOscillator]);

  // Direct DOM updater for 60fps Binance top-of-chart OHLCV + Indicator stats overlay (0 React re-renders)
  const updateStatsOverlayDOM = useCallback(
    (idx) => {
      const targetIdx = idx >= 0 && idx < candles.length ? idx : candles.length - 1;
      const c = targetIdx >= 0 ? candles[targetIdx] : null;
      if (!c) return;

      const isUp = c.close >= c.open;
      const toneClass = isUp ? 'text-[#0ecb81]' : 'text-[#f6465d]';
      const chgPct = c.open > 0 ? ((c.close - c.open) / c.open) * 100 : 0;
      const ampPct = c.low > 0 ? ((c.high - c.low) / c.low) * 100 : 0;

      if (statTimeRef.current) statTimeRef.current.textContent = formatFullKlineTime(c.time);
      if (statORef.current) {
        statORef.current.textContent = formatPricePrecise(c.open);
        statORef.current.className = toneClass;
      }
      if (statHRef.current) {
        statHRef.current.textContent = formatPricePrecise(c.high);
        statHRef.current.className = toneClass;
      }
      if (statLRef.current) {
        statLRef.current.textContent = formatPricePrecise(c.low);
        statLRef.current.className = toneClass;
      }
      if (statCRef.current) {
        statCRef.current.textContent = formatPricePrecise(c.close);
        statCRef.current.className = toneClass;
      }
      if (statChgRef.current) {
        statChgRef.current.textContent = `${chgPct >= 0 ? '+' : ''}${chgPct.toFixed(2)}%`;
        statChgRef.current.className = toneClass;
      }
      if (statAmpRef.current) {
        statAmpRef.current.textContent = `${ampPct.toFixed(2)}%`;
      }
      if (statVolRef.current) {
        statVolRef.current.textContent = formatCompactVolume(c.volume);
      }

      // Update hovered indicator values
      for (let i = 0; i < indicators.overlays.length; i++) {
        const ov = indicators.overlays[i];
        const el = indValRefs.current.get(ov.id);
        if (!el) continue;
        if (ov.type === 'bollinger') {
          const u = ov.upper?.[targetIdx];
          const m = ov.middle?.[targetIdx];
          const l = ov.lower?.[targetIdx];
          el.textContent =
            Number.isFinite(u) && Number.isFinite(m) && Number.isFinite(l)
              ? `UP ${formatPricePrecise(u)} · MB ${formatPricePrecise(m)} · DN ${formatPricePrecise(l)}`
              : '—';
        } else if (ov.type === 'noise_band') {
          const u = ov.upper?.[targetIdx];
          const a = ov.anchor?.[targetIdx];
          const l = ov.lower?.[targetIdx];
          el.textContent =
            Number.isFinite(u) && Number.isFinite(a) && Number.isFinite(l)
              ? `UP ${formatPricePrecise(u)} · ANC ${formatPricePrecise(a)} · DN ${formatPricePrecise(l)}`
              : '—';
        } else if (ov.type === 'donchian') {
          const u = ov.upper?.[targetIdx];
          const l = ov.lower?.[targetIdx];
          el.textContent =
            Number.isFinite(u) && Number.isFinite(l)
              ? `H ${formatPricePrecise(u)} · L ${formatPricePrecise(l)}`
              : '—';
        } else if (ov.type === 'supertrend') {
          const v = ov.values?.[targetIdx];
          el.textContent = Number.isFinite(v) ? formatPricePrecise(v) : '—';
        } else if (ov.type === 'macd_second_engulf') {
          const z =
            ov.zones?.find((zone) => zone.c1Idx === targetIdx || zone.c2Idx === targetIdx) ||
            ov.activeZone ||
            null;
          if (!z) {
            el.textContent = 'Watching';
          } else {
            const stateTag =
              z.state === 'engulfed_bar1'
                ? `${z.side === 'LONG' ? 'L' : 'S'} #1 ✓ Opp`
                : z.state === 'engulfed'
                  ? `${z.side === 'LONG' ? 'L' : 'S'} #2 ✓`
                  : z.state === 'armed_bar1'
                    ? 'ARMED #1'
                    : 'AWAIT #2';
            const levelText =
              z.mode === 'close_range'
                ? `${z.side === 'SHORT' ? '<' : '>'}${formatPricePrecise(z.targetPrice)}`
                : `${formatPricePrecise(z.lower)}–${formatPricePrecise(z.upper)}`;
            el.textContent = `${stateTag} · ${levelText}`;
          }
        } else {
          const v = ov.series?.[targetIdx];
          el.textContent = Number.isFinite(v) ? formatPricePrecise(v) : '—';
        }
      }

      if (oscValRef.current && indicators.oscillator) {
        const osc = indicators.oscillator;
        if (osc.type === 'rsi') {
          const v = osc.series?.[targetIdx];
          oscValRef.current.textContent = Number.isFinite(v) ? v.toFixed(1) : '—';
        } else if (osc.type === 'efficiency_ratio') {
          const v = osc.series?.[targetIdx];
          const d = osc.dirs?.[targetIdx] ?? 0;
          const thr = Number(osc.threshold ?? 0.30);
          oscValRef.current.textContent = Number.isFinite(v)
            ? `${v.toFixed(2)} · ${v >= thr ? (d < 0 ? 'TREND ↓' : 'TREND ↑') : 'CHOP'}`
            : '—';
        } else if (osc.type === 'macd') {
          const m = osc.macdLine?.[targetIdx];
          const s = osc.signalLine?.[targetIdx];
          const h = osc.histogram?.[targetIdx];
          const prevH = targetIdx > 0 ? osc.histogram?.[targetIdx - 1] : null;
          const pbcState = osc.pbcStates?.[targetIdx] || null;
          const barStyle = Number.isFinite(h) ? getMacdHistogramBarStyle(h, prevH, pbcState) : null;
          const pbcSuffix = barStyle?.tag ? ` · ${barStyle.tag}` : '';
          oscValRef.current.textContent =
            Number.isFinite(m) && Number.isFinite(s)
              ? `DIF ${m.toFixed(3)} · DEA ${s.toFixed(3)} · H ${(h || 0).toFixed(3)}${pbcSuffix}`
              : '—';
        }
      }
    },
    [candles, indicators]
  );

  // Paint lightweight 60fps Overlay Layer (Crosshair + exact Y Price Pill + exact X Time Pill)
  const paintOverlay = useCallback(() => {
    const canvas = overlayCanvasRef.current;
    const sc = scaleRef.current;
    if (!canvas || !sc || containerWidth <= 0) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.floor(containerWidth * dpr);
    const targetH = Math.floor(activeChartHeight * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, containerWidth, activeChartHeight);

    const hv = hoverStateRef.current;
    if (!hv.active || hv.idx < 0 || hv.idx >= candles.length) {
      ctx.restore();
      return;
    }

    const { padLeft, padRight, padTop, plotW, priceH, oscTop, oscHeight, pMin, pMax, floatStart, slotW } = sc;
    const c = candles[hv.idx];
    if (!c) {
      ctx.restore();
      return;
    }

    const cx = padLeft + (hv.idx - floatStart + 0.5) * slotW;
    if (cx < padLeft - slotW * 0.5 || cx > padLeft + plotW + slotW * 0.5) {
      ctx.restore();
      return;
    }

    const bottomY = hasOscillator ? oscTop + oscHeight : padTop + priceH;
    const clampedCx = Math.max(padLeft, Math.min(padLeft + plotW, cx));
    const clampedY = Math.max(padTop, Math.min(padTop + priceH, hv.y));
    const cy = Math.round(clampedY) + 0.5;

    // 1. Crisp Binance dashed vertical & horizontal crosshair lines
    ctx.strokeStyle = BINANCE_CROSSHAIR;
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(clampedCx, padTop);
    ctx.lineTo(clampedCx, bottomY);
    if (hv.y >= padTop && hv.y <= padTop + priceH) {
      ctx.moveTo(padLeft, cy);
      ctx.lineTo(padLeft + plotW, cy);
    }
    ctx.stroke();
    ctx.setLineDash([]);

    // 2. Highlight dot on candle close
    const closeY = padTop + ((pMax - c.close) / Math.max(1e-12, pMax - pMin)) * priceH;
    if (cx >= padLeft && cx <= padLeft + plotW && closeY >= padTop && closeY <= padTop + priceH) {
      ctx.fillStyle = c.close >= c.open ? BINANCE_UP : BINANCE_DOWN;
      ctx.beginPath();
      ctx.arc(cx, closeY, 2.8, 0, Math.PI * 2);
      ctx.fill();
    }

    // 3. Binance Right-Axis Cursor Price Pill
    if (hv.y >= padTop && hv.y <= padTop + priceH) {
      const hoverPrice = pMax - ((clampedY - padTop) / priceH) * (pMax - pMin);
      const pillX = padLeft + plotW + 1;
      const pillW = padRight - 2;
      const pillH = 17;
      ctx.fillStyle = '#2b3139';
      ctx.strokeStyle = '#474d57';
      ctx.lineWidth = 1;
      drawRoundedRect(ctx, pillX, cy - pillH / 2, pillW, pillH, 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#eaecef';
      ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(formatPricePrecise(hoverPrice), pillX + 4, cy + 0.5);
    }

    // 4. Binance Bottom-Axis Cursor Time Pill
    const timeStr = formatFullKlineTime(c.time).slice(5); // MM/DD HH:MM
    ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
    const tw = ctx.measureText(timeStr).width + 12;
    const tx = Math.max(padLeft, Math.min(padLeft + plotW - tw, clampedCx - tw / 2));
    const ty = bottomY + 3;
    ctx.fillStyle = '#2b3139';
    ctx.strokeStyle = '#474d57';
    ctx.lineWidth = 1;
    drawRoundedRect(ctx, tx, ty, tw, 16, 2);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#eaecef';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(timeStr, tx + tw / 2, ty + 8.5);

    ctx.restore();
  }, [candles, containerWidth, activeChartHeight, hasOscillator]);

  // Imperative Base Canvas Paint Callback (reads continuous `floatViewRef` so 120fps pan/zoom/inertia bypasses React!)
  const paintBase = useCallback(() => {
    const canvas = baseCanvasRef.current;
    if (!canvas || containerWidth <= 0 || candles.length === 0) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.floor(containerWidth * dpr);
    const targetH = Math.floor(activeChartHeight * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.fillStyle = BINANCE_BG;
    ctx.fillRect(0, 0, containerWidth, activeChartHeight);

    const { padLeft, padRight, padTop, plotW, priceH, oscTop, oscHeight } = layout;
    const n = candles.length;
    const rawFv = floatViewRef.current;
    const fallbackSpan = Math.max(1, viewRangeRef.current.end - viewRangeRef.current.start + 1);
    const clampedFv = clampFloatViewport({
      start: rawFv.span > 0 ? rawFv.start : viewRangeRef.current.start,
      span: rawFv.span > 0 ? rawFv.span : fallbackSpan,
      totalBars: n,
      minSpan: 12,
    });
    const floatStart = clampedFv.start;
    const visCount = Math.max(1, clampedFv.span);
    // Reserve smooth Bybit/Binance-style right-side whitespace with constant candle width during horizontal pan
    const rightPadBars = computeRightPadBars(visCount);
    const rightGapSlots = rightPadBars;
    const slotW = plotW / (visCount + rightGapSlots);
    const bodyW = Math.max(2, Math.min(13, slotW * 0.68));
    const totalVisibleSlots = visCount + rightGapSlots;

    // Draw bounds include 1 extra offscreen bar on each edge so candles glide pixel-for-pixel behind clipped plot edges
    const start = Math.max(0, Math.min(n - 1, Math.floor(floatStart)));
    const end = Math.max(start, Math.min(n - 1, Math.ceil(floatStart + totalVisibleSlots - 1)));
    const drawStart = Math.max(0, start - 1);
    const drawEnd = Math.min(n - 1, end + 1);

    let minP = Infinity;
    let maxP = -Infinity;
    let maxVol = 0;

    for (let i = start; i <= end; i++) {
      const c = candles[i];
      if (c.low < minP) minP = c.low;
      if (c.high > maxP) maxP = c.high;
      if (c.volume > maxVol) maxVol = c.volume;
    }

    const activeOverlays = indicators.overlays.filter((ov) => !disabledOverlays[ov.id]);
    for (let o = 0; o < activeOverlays.length; o++) {
      const ov = activeOverlays[o];
      const seriesList =
        ov.type === 'bollinger' || ov.type === 'donchian' || ov.type === 'noise_band'
          ? [ov.upper, ov.lower]
          : ov.type === 'supertrend'
            ? [ov.values]
            : [ov.series];
      for (let s = 0; s < seriesList.length; s++) {
        const arr = seriesList[s];
        if (!arr) continue;
        for (let i = start; i <= end; i++) {
          const v = arr[i];
          if (v !== null && v !== undefined && Number.isFinite(v)) {
            if (v < minP) minP = v;
            if (v > maxP) maxP = v;
          }
        }
      }
    }

    const midCandle = (minP + maxP) / 2;
    if (showMarkers && markers.levels.length > 0 && Number.isFinite(midCandle) && midCandle > 0) {
      for (let i = 0; i < markers.levels.length; i++) {
        const lp = markers.levels[i].price;
        if (Math.abs(lp - midCandle) / midCandle <= 0.18) {
          if (lp < minP) minP = lp;
          if (lp > maxP) maxP = lp;
        }
      }
    }

    if (!Number.isFinite(minP) || !Number.isFinite(maxP) || maxP <= minP) {
      const ref = Number.isFinite(minP) && minP > 0 ? minP : 100;
      minP = ref * 0.99;
      maxP = ref * 1.01;
    }

    const pricePad = (maxP - minP) * 0.14;
    const pMin = minP - pricePad;
    const pMax = maxP + pricePad;
    const pRange = Math.max(1e-12, pMax - pMin);

    // Save scale projection for zero-overhead 60fps overlay crosshair & wheel/drag/inertia gestures
    scaleRef.current = {
      padLeft,
      padRight,
      padTop,
      plotW,
      priceH,
      oscTop,
      oscHeight,
      pMin,
      pMax,
      start,
      end,
      floatStart,
      span: visCount,
      rightGapSlots,
      slotW,
    };

    const xOf = (idx) => padLeft + (idx - floatStart + 0.5) * slotW;
    const yOf = (val) => padTop + ((pMax - val) / pRange) * priceH;

    // 1. Subtle right-axis divider & Binance bottom border
    const axisX = Math.round(padLeft + plotW) + 0.5;
    const bottomY = hasOscillator ? oscTop + oscHeight : padTop + priceH;
    ctx.strokeStyle = 'rgba(132, 142, 156, 0.16)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(axisX, 0);
    ctx.lineTo(axisX, bottomY);
    ctx.moveTo(padLeft, Math.round(bottomY) + 0.5);
    ctx.lineTo(containerWidth, Math.round(bottomY) + 0.5);
    ctx.stroke();

    // Prepare right-axis badges BEFORE static Y-grid text so badges resolve cleanly and never overlap ticks
    const lastBar = candles[n - 1];
    const badgeSpecs = [];
    if (lastBar) {
      const rawLastY = yOf(lastBar.close);
      if (rawLastY >= padTop - 4 && rawLastY <= padTop + priceH + 4) {
        badgeSpecs.push({
          id: '__last_close__',
          kind: 'last',
          y: rawLastY,
          rawY: rawLastY,
          halfH: 8,
          priority: 10,
          color: lastBar.close >= lastBar.open ? BINANCE_UP : BINANCE_DOWN,
          text: formatPricePrecise(lastBar.close),
          subtle: false,
        });
      }
    }
    if (showMarkers && markers.levels.length > 0) {
      const sortedLevels = markers.sortedLevels || markers.levels;
      for (let i = 0; i < sortedLevels.length; i++) {
        const lv = sortedLevels[i];
        const rawY = yOf(lv.price);
        if (rawY < padTop - 4 || rawY > padTop + priceH + 4) continue;
        badgeSpecs.push({
          id: lv.id || `lvl-${i}`,
          kind: 'level',
          y: rawY,
          rawY,
          halfH: 7,
          priority: 5,
          color: lv.color,
          text: lv.label,
          dashed: lv.dashed,
          subtle: lv.subtle,
        });
      }
    }
    const resolvedBadges = resolveVerticalBadgePositions(
      badgeSpecs,
      padTop + 9,
      padTop + priceH - 9,
      3
    );

    const gridRows = priceH < 180 ? 4 : 5;
    ctx.font = '500 10px ui-monospace, SFMono-Regular, Menlo, monospace';
    ctx.textBaseline = 'middle';

    for (let g = 0; g <= gridRows; g++) {
      const frac = g / gridRows;
      const y = Math.round(padTop + frac * priceH) + 0.5;
      const priceVal = pMax - frac * pRange;

      ctx.strokeStyle = BINANCE_GRID;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padLeft, y);
      ctx.lineTo(padLeft + plotW, y);
      ctx.stroke();

      const collidesWithBadge = resolvedBadges.some((b) => Math.abs(b.y - y) < b.halfH + 6);
      if (!collidesWithBadge) {
        ctx.fillStyle = BINANCE_AXIS_TEXT;
        ctx.textAlign = 'left';
        ctx.fillText(formatPricePrecise(priceVal), padLeft + plotW + 6, y);
      }
    }

    // 2. Stable-Index Vertical Time Grid & Non-Overlapping X-Axis Ticks
    const xTicks = Math.max(3, Math.min(7, Math.floor(plotW / 96)));
    const tickStep = Math.max(1, Math.round(visCount / xTicks));
    const firstTickIdx = Math.ceil(drawStart / tickStep) * tickStep;
    const timeAxisY = bottomY + 12;
    let lastLabelRight = padLeft - 8;
    const maxLabelRight = padLeft + plotW - 2;

    for (let idx = firstTickIdx; idx <= drawEnd; idx += tickStep) {
      if (idx < 0 || idx >= n) continue;
      const x = xOf(idx);
      if (x < padLeft || x > padLeft + plotW) continue;

      ctx.strokeStyle = 'rgba(132, 142, 156, 0.06)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, padTop);
      ctx.lineTo(x, bottomY);
      ctx.stroke();

      const label = formatAxisTime(candles[idx].time, interval);
      const tw = ctx.measureText(label).width;
      const leftEdge = x - tw / 2;
      const rightEdge = x + tw / 2;
      if (leftEdge >= lastLabelRight + 10 && rightEdge <= maxLabelRight) {
        ctx.fillStyle = BINANCE_AXIS_TEXT;
        ctx.textAlign = 'center';
        ctx.fillText(label, x, timeAxisY);
        lastLabelRight = rightEdge;
      }
    }

    // Clip all price-pane bands, volume, indicators, candlesticks, and candle pins cleanly to plot area!
    ctx.save();
    ctx.beginPath();
    ctx.rect(padLeft, padTop, plotW, priceH);
    ctx.clip();

    // 3. Subtle Entry <-> Exit shaded P&L band for closed trades (+ dashed violet What-If diff band)
    if (showMarkers) {
      const entryPin = markers.pins.find((p) => p.kind === 'entry');
      const exitPin = markers.pins.find((p) => p.kind === 'exit');
      if (entryPin && exitPin) {
        const i1 = Math.min(entryPin.index, exitPin.index);
        const i2 = Math.max(entryPin.index, exitPin.index);
        if (i2 >= drawStart && i1 <= drawEnd) {
          const x1 = xOf(i1) - slotW * 0.35;
          const x2 = xOf(i2) + slotW * 0.35;
          const y1 = Math.max(padTop, Math.min(padTop + priceH, yOf(entryPin.price)));
          const y2 = Math.max(padTop, Math.min(padTop + priceH, yOf(exitPin.price)));
          const isWin = Number(trade?.pnl || 0) >= 0;
          ctx.fillStyle = isWin ? 'rgba(14, 203, 129, 0.07)' : 'rgba(246, 70, 93, 0.07)';
          ctx.fillRect(x1, Math.min(y1, y2), Math.max(4, x2 - x1), Math.max(2, Math.abs(y2 - y1)));
        }
      }

      const altEntryPin = markers.pins.find((p) => p.kind === 'alt-entry') || entryPin;
      const altExitPin = markers.pins.find((p) => p.kind === 'alt-exit');
      if (altEntryPin && altExitPin) {
        const ai1 = Math.min(altEntryPin.index, altExitPin.index);
        const ai2 = Math.max(altEntryPin.index, altExitPin.index);
        if (ai2 >= drawStart && ai1 <= drawEnd) {
          const ax1 = xOf(ai1) - slotW * 0.35;
          const ax2 = xOf(ai2) + slotW * 0.35;
          const ay1 = Math.max(padTop, Math.min(padTop + priceH, yOf(altEntryPin.price)));
          const ay2 = Math.max(padTop, Math.min(padTop + priceH, yOf(altExitPin.price)));
          ctx.save();
          ctx.fillStyle = 'rgba(167, 139, 250, 0.09)';
          ctx.strokeStyle = 'rgba(167, 139, 250, 0.65)';
          ctx.lineWidth = 1;
          ctx.setLineDash([4, 3]);
          const rx = ax1;
          const ry = Math.min(ay1, ay2);
          const rw = Math.max(4, ax2 - ax1);
          const rh = Math.max(2, Math.abs(ay2 - ay1));
          ctx.fillRect(rx, ry, rw, rh);
          ctx.strokeRect(rx, ry, rw, rh);
          ctx.restore();
        }
      }
    }

    // 4. Subtle Volume Histogram (bottom 15% of price pane)
    if (maxVol > 0) {
      const volMaxH = Math.max(14, priceH * 0.15);
      const volBaseY = padTop + priceH;
      for (let i = drawStart; i <= drawEnd; i++) {
        const c = candles[i];
        const vh = (c.volume / maxVol) * volMaxH;
        const x = xOf(i);
        ctx.fillStyle = c.close >= c.open ? 'rgba(14, 203, 129, 0.2)' : 'rgba(246, 70, 93, 0.2)';
        ctx.fillRect(x - bodyW / 2, volBaseY - vh, bodyW, vh);
      }
    }

    // 5. Strategy Indicator Overlays
    const drawLine = (arr, color, width = 1.35, dashed = false, breaks = null) => {
      if (!arr) return;
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.setLineDash(dashed ? [4, 3] : []);
      ctx.beginPath();
      let started = false;
      for (let i = drawStart; i <= drawEnd; i++) {
        const v = arr[i];
        if (v === null || v === undefined || !Number.isFinite(v)) {
          started = false;
          continue;
        }
        if (breaks && breaks[i]) {
          started = false;
        }
        const x = xOf(i);
        const y = yOf(v);
        if (!started) {
          ctx.moveTo(x, y);
          started = true;
        } else {
          ctx.lineTo(x, y);
        }
      }
      ctx.stroke();
      ctx.setLineDash([]);
    };

    for (let o = 0; o < activeOverlays.length; o++) {
      const ov = activeOverlays[o];
      if (ov.type === 'bollinger') {
        ctx.fillStyle = 'rgba(168, 85, 247, 0.05)';
        ctx.beginPath();
        let firstIdx = -1;
        let lastIdx = -1;
        for (let i = drawStart; i <= drawEnd; i++) {
          if (ov.upper[i] !== null && ov.lower[i] !== null) {
            if (firstIdx === -1) {
              firstIdx = i;
              ctx.moveTo(xOf(i), yOf(ov.upper[i]));
            } else {
              ctx.lineTo(xOf(i), yOf(ov.upper[i]));
            }
            lastIdx = i;
          }
        }
        if (firstIdx !== -1) {
          for (let i = lastIdx; i >= firstIdx; i--) {
            if (ov.lower[i] !== null) ctx.lineTo(xOf(i), yOf(ov.lower[i]));
          }
          ctx.closePath();
          ctx.fill();
        }
        drawLine(ov.upper, 'rgba(168, 85, 247, 0.7)', 1.1, false);
        drawLine(ov.middle, 'rgba(168, 85, 247, 0.45)', 1.0, true);
        drawLine(ov.lower, 'rgba(168, 85, 247, 0.7)', 1.1, false);
      } else if (ov.type === 'noise_band') {
        // Shaded Volatility Noise Area split cleanly across UTC day open resets
        ctx.fillStyle = 'rgba(34, 211, 238, 0.06)';
        let segStart = -1;
        const flushNoiseFill = (segEnd) => {
          if (segStart === -1 || segEnd < segStart) return;
          ctx.beginPath();
          ctx.moveTo(xOf(segStart), yOf(ov.upper[segStart]));
          for (let k = segStart + 1; k <= segEnd; k++) {
            if (ov.upper[k] !== null) ctx.lineTo(xOf(k), yOf(ov.upper[k]));
          }
          for (let k = segEnd; k >= segStart; k--) {
            if (ov.lower[k] !== null) ctx.lineTo(xOf(k), yOf(ov.lower[k]));
          }
          ctx.closePath();
          ctx.fill();
          segStart = -1;
        };
        for (let i = drawStart; i <= drawEnd; i++) {
          const valid = ov.upper[i] !== null && ov.lower[i] !== null;
          if (!valid) {
            flushNoiseFill(i - 1);
            continue;
          }
          if (ov.dayBreak?.[i] && segStart !== -1) {
            flushNoiseFill(i - 1);
          }
          if (segStart === -1) segStart = i;
        }
        flushNoiseFill(drawEnd);

        drawLine(ov.upper, 'rgba(34, 211, 238, 0.85)', 1.2, false, ov.dayBreak);
        drawLine(ov.anchor, 'rgba(240, 185, 11, 0.7)', 1.1, true, ov.dayBreak);
        drawLine(ov.lower, 'rgba(34, 211, 238, 0.85)', 1.2, false, ov.dayBreak);
      } else if (ov.type === 'donchian') {
        drawLine(ov.upper, 'rgba(56, 189, 248, 0.65)', 1.1, true);
        drawLine(ov.lower, 'rgba(56, 189, 248, 0.65)', 1.1, true);
      } else if (ov.type === 'supertrend') {
        ctx.lineWidth = 1.6;
        for (let i = Math.max(drawStart + 1, 1); i <= drawEnd; i++) {
          const prevV = ov.values[i - 1];
          const currV = ov.values[i];
          if (prevV === null || currV === null || ov.dirs[i] !== ov.dirs[i - 1]) continue;
          ctx.strokeStyle = ov.dirs[i] >= 0 ? BINANCE_UP : BINANCE_DOWN;
          ctx.beginPath();
          ctx.moveTo(xOf(i - 1), yOf(prevV));
          ctx.lineTo(xOf(i), yOf(currV));
          ctx.stroke();
        }
      } else if (ov.type === 'macd_second_engulf') {
        const zones = Array.isArray(ov.zones) ? ov.zones : [];
        for (let zi = 0; zi < zones.length; zi++) {
          const z = zones[zi];
          if (!z || z.state === 'missed') continue;
          const endBarIdx = z.c2Idx !== null ? z.c2Idx : z.c1Idx;
          if (endBarIdx < drawStart - 1 || z.c1Idx > drawEnd + 1) continue;

          const isLiveArmed = z.state === 'armed_bar1' || z.state === 'awaiting_bar2';
          const isLongZone = z.side === 'LONG';
          const accentColor = isLiveArmed
            ? '#f59e0b'
            : isLongZone
              ? BINANCE_UP
              : BINANCE_DOWN;
          const fillRgba = isLiveArmed
            ? 'rgba(245, 158, 11, 0.13)'
            : isLongZone
              ? 'rgba(14, 203, 129, 0.09)'
              : 'rgba(246, 70, 93, 0.09)';

          const x1 = xOf(z.c1Idx) - bodyW * 0.65;
          const projectedX2 =
            z.c2Idx !== null
              ? xOf(z.c2Idx) + bodyW * 0.65
              : Math.min(padLeft + plotW - 4, xOf(z.c1Idx) + Math.max(slotW * 1.45, bodyW * 2));
          const boxW = Math.max(bodyW * 1.3, projectedX2 - x1);

          const yTop = yOf(z.upper);
          const yBot = yOf(z.lower);
          const yTarget = yOf(z.targetPrice);

          ctx.save();
          // Shaded C1 reference zone for Body / Full Range modes (and faint band for close_range when live)
          if (z.mode !== 'close_range' || isLiveArmed) {
            const boxH = Math.max(2, yBot - yTop);
            ctx.fillStyle = fillRgba;
            ctx.fillRect(x1, yTop, boxW, boxH);
          }

          // Dashed reference line(s)
          ctx.strokeStyle = accentColor;
          ctx.lineWidth = isLiveArmed ? 1.35 : 1.0;
          ctx.setLineDash(isLiveArmed ? [4, 2.5] : [2.5, 2.5]);
          if (z.mode === 'close_range') {
            ctx.beginPath();
            ctx.moveTo(x1, yTarget);
            ctx.lineTo(x1 + boxW, yTarget);
            ctx.stroke();
          } else {
            ctx.beginPath();
            ctx.moveTo(x1, yTop);
            ctx.lineTo(x1 + boxW, yTop);
            ctx.moveTo(x1, yBot);
            ctx.lineTo(x1 + boxW, yBot);
            ctx.stroke();
          }
          ctx.setLineDash([]);

          // Compact #1 / #2 badges (keep clean when zoomed far out)
          if (slotW >= 4.5 || isLiveArmed) {
            const c1Candle = candles[z.c1Idx];
            const c1X = xOf(z.c1Idx);
            const c1TagY = isLongZone
              ? Math.min(padTop + priceH - 12, yOf(c1Candle.low) + 10)
              : Math.max(padTop + 12, yOf(c1Candle.high) - 10);

            ctx.font = '700 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';

            const isBar1OppEngulf = z.state === 'engulfed_bar1';
            const tag1Text = isBar1OppEngulf ? 'Opp' : '#1';
            const tw1 = ctx.measureText(tag1Text).width + 6;
            ctx.fillStyle = 'rgba(17, 20, 24, 0.88)';
            ctx.strokeStyle = accentColor;
            ctx.lineWidth = 0.9;
            drawRoundedRect(ctx, c1X - tw1 / 2, c1TagY - 6.5, tw1, 13, 3);
            ctx.fill();
            ctx.stroke();
            ctx.fillStyle = accentColor;
            ctx.fillText(tag1Text, c1X, c1TagY + 0.5);

            if ((z.state === 'engulfed' || isBar1OppEngulf) && z.c2Idx !== null && candles[z.c2Idx]) {
              const c2Candle = candles[z.c2Idx];
              const c2X = xOf(z.c2Idx);
              const c2TagY = isLongZone
                ? Math.max(padTop + 12, yOf(c2Candle.high) - 11)
                : Math.min(padTop + priceH - 12, yOf(c2Candle.low) + 11);
              const tag2Text = isBar1OppEngulf ? '#1 ✓' : '#2 ✓';
              const tw2 = ctx.measureText(tag2Text).width + 7;
              ctx.fillStyle = accentColor;
              drawRoundedRect(ctx, c2X - tw2 / 2, c2TagY - 7, tw2, 14, 3);
              ctx.fill();
              ctx.fillStyle = '#0b0e11';
              ctx.fillText(tag2Text, c2X, c2TagY + 0.5);
            } else if (isLiveArmed) {
              const targetLabel =
                z.mode === 'close_range'
                  ? `C1 ${isLongZone ? '>' : '<'} ${formatPricePrecise(z.targetPrice)}`
                  : z.mode === 'body'
                    ? `C1 Body (${z.state === 'armed_bar1' ? 'Armed' : 'Await #2'})`
                    : `C1 Range (${z.state === 'armed_bar1' ? 'Armed' : 'Await #2'})`;
              const pillW = ctx.measureText(targetLabel).width + 10;
              const pillX = Math.max(
                padLeft + 4,
                Math.min(padLeft + plotW - pillW - 4, x1 + boxW - pillW)
              );
              const pillY = Math.max(
                padTop + 10,
                Math.min(padTop + priceH - 12, (isLongZone ? yTop - 10 : yBot + 10))
              );
              ctx.fillStyle = 'rgba(245, 158, 11, 0.94)';
              drawRoundedRect(ctx, pillX, pillY - 7.5, pillW, 15, 3);
              ctx.fill();
              ctx.fillStyle = '#0b0e11';
              ctx.textAlign = 'left';
              ctx.fillText(targetLabel, pillX + 5, pillY + 0.5);
            }
          }
          ctx.restore();
        }
      } else {
        drawLine(ov.series, ov.color || '#f0b90b', 1.35, ov.type === 'vwap');
      }
    }

    // 6. Sub-pixel Smooth Binance Candlesticks (wicks aligned cleanly to fractional candle centers)
    for (let i = drawStart; i <= drawEnd; i++) {
      const c = candles[i];
      const cx = xOf(i);
      const isUp = c.close >= c.open;
      const color = isUp ? BINANCE_UP : BINANCE_DOWN;

      const yHigh = yOf(c.high);
      const yLow = yOf(c.low);
      const yOpen = yOf(c.open);
      const yClose = yOf(c.close);

      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx, yHigh);
      ctx.lineTo(cx, yLow);
      ctx.stroke();

      const top = Math.min(yOpen, yClose);
      const bh = Math.max(1.5, Math.abs(yClose - yOpen));
      ctx.fillStyle = color;
      ctx.fillRect(cx - bodyW / 2, top, bodyW, bh);
    }

    // 7 & 8 (Plot Lines Only). Dotted Last Close + Trade Level Lines inside plot clip
    for (let b = 0; b < badgeSpecs.length; b++) {
      const lv = badgeSpecs[b];
      const ly = Math.round(lv.rawY) + 0.5;
      if (ly < padTop || ly > padTop + priceH) continue;
      ctx.save();
      ctx.strokeStyle = lv.color;
      if (lv.kind === 'last') {
        ctx.globalAlpha = 0.55;
        ctx.lineWidth = 1;
        ctx.setLineDash([2, 2]);
      } else {
        ctx.globalAlpha = lv.subtle ? 0.5 : 0.85;
        ctx.lineWidth = lv.subtle ? 1 : 1.15;
        if (lv.dashed) ctx.setLineDash([4, 3]);
      }
      ctx.beginPath();
      ctx.moveTo(padLeft, ly);
      ctx.lineTo(padLeft + plotW, ly);
      ctx.stroke();
      ctx.restore();
    }

    // 9. Clean Binance-style Candle-Pinned Directional Markers with collision avoidance
    const placedTagBoxes = [];
    const reserveNonOverlappingTagY = (boxX, boxW, preferredY, boxH, pushUpFirst) => {
      const minCenter = padTop + boxH / 2 + 2;
      const maxCenter = padTop + priceH - boxH / 2 - 2;
      let y = Math.max(minCenter, Math.min(maxCenter, preferredY));
      const collides = (candY) => {
        const y1 = candY - boxH / 2 - 2;
        const y2 = candY + boxH / 2 + 2;
        return placedTagBoxes.some(
          (r) => !(boxX + boxW + 2 < r.x1 || boxX - 2 > r.x2 || y2 < r.y1 || y1 > r.y2)
        );
      };
      if (collides(y)) {
        const step = boxH + 3;
        for (let k = 1; k <= 4; k++) {
          const dirA = pushUpFirst ? y - k * step : y + k * step;
          if (dirA >= minCenter && dirA <= maxCenter && !collides(dirA)) {
            y = dirA;
            break;
          }
          const dirB = pushUpFirst ? y + k * step : y - k * step;
          if (dirB >= minCenter && dirB <= maxCenter && !collides(dirB)) {
            y = dirB;
            break;
          }
        }
      }
      placedTagBoxes.push({
        x1: boxX,
        x2: boxX + boxW,
        y1: y - boxH / 2,
        y2: y + boxH / 2,
      });
      return y;
    };

    if (showMarkers) {
      for (let i = 0; i < markers.pins.length; i++) {
        const pin = markers.pins[i];
        if (pin.index < drawStart || pin.index > drawEnd) continue;
        const c = candles[pin.index];
        const x = xOf(pin.index);
        if (x < padLeft - 24 || x > padLeft + plotW + 24) continue;
        const isEntry = pin.kind === 'entry' || pin.kind === 'alt-entry';
        const isExit = pin.kind === 'exit' || pin.kind === 'alt-exit';
        const isAltDiamond = pin.kind === 'alt-entry' || pin.kind === 'alt-exit';
        const isAltSkip = pin.kind === 'alt-skip';
        const placeBelow = isEntry ? pin.isLong : isExit ? !pin.isLong : pin.isLong;

        const anchorY = placeBelow
          ? Math.min(padTop + priceH - 22, yOf(c.low) + 8)
          : Math.max(padTop + 22, yOf(c.high) - 8);

        ctx.fillStyle = pin.color;
        ctx.beginPath();
        if (isAltDiamond) {
          ctx.moveTo(x, anchorY - 4.5);
          ctx.lineTo(x + 4.5, anchorY);
          ctx.lineTo(x, anchorY + 4.5);
          ctx.lineTo(x - 4.5, anchorY);
          ctx.closePath();
          ctx.fill();
        } else if (isAltSkip) {
          ctx.strokeStyle = pin.color;
          ctx.lineWidth = 1.5;
          ctx.arc(x, anchorY, 4, 0, Math.PI * 2);
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(x - 2.6, anchorY - 2.6);
          ctx.lineTo(x + 2.6, anchorY + 2.6);
          ctx.stroke();
        } else if (isExit) {
          ctx.arc(x, anchorY, 3.8, 0, Math.PI * 2);
          ctx.fill();
        } else if (placeBelow) {
          ctx.moveTo(x, anchorY - 4.5);
          ctx.lineTo(x - 4, anchorY + 3.5);
          ctx.lineTo(x + 4, anchorY + 3.5);
          ctx.closePath();
          ctx.fill();
        } else {
          ctx.moveTo(x, anchorY + 4.5);
          ctx.lineTo(x - 4, anchorY - 3.5);
          ctx.lineTo(x + 4, anchorY - 3.5);
          ctx.closePath();
          ctx.fill();
        }

        const boxH = 13;
        ctx.font = '700 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
        const txtW = ctx.measureText(pin.label).width;
        const boxW = txtW + 8;
        const boxX = Math.max(padLeft + 2, Math.min(padLeft + plotW - boxW - 2, x - boxW / 2));
        const rawTagY = placeBelow ? anchorY + 11 : anchorY - 11;
        const tagY = reserveNonOverlappingTagY(boxX, boxW, rawTagY, boxH, placeBelow);

        ctx.fillStyle = 'rgba(11, 14, 17, 0.9)';
        ctx.strokeStyle = pin.color;
        ctx.lineWidth = 1;
        drawRoundedRect(ctx, boxX, tagY - boxH / 2, boxW, boxH, 2.5);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = pin.color;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(pin.label, boxX + boxW / 2, tagY + 0.5);
      }
    }

    // 9b. On-Demand MACD Divergence / Convergence P1 -> P2 Overlay on Price Pane
    if (showDivConv && activeDivConvPattern?.pivot1 && activeDivConvPattern?.pivot2) {
      const pat = activeDivConvPattern;
      const i1 = pat.pivot1.index;
      const i2 = pat.pivot2.index;
      if (i1 >= 0 && i2 >= 0 && i1 < candles.length && i2 < candles.length && i2 >= drawStart && i1 <= drawEnd) {
        const patColor =
          pat.category === 'convergence'
            ? '#a855f7'
            : pat.direction === 'LONG'
              ? BINANCE_UP
              : BINANCE_DOWN;
        const x1 = xOf(i1);
        const y1 = yOf(pat.pivot1.price);
        const x2 = xOf(i2);
        const y2 = yOf(pat.pivot2.price);

        ctx.strokeStyle = patColor;
        ctx.lineWidth = 1.75;
        ctx.setLineDash([5, 3]);
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        ctx.setLineDash([]);

        const drawPivotNode = (px, py, tag) => {
          ctx.fillStyle = '#0b0e11';
          ctx.strokeStyle = patColor;
          ctx.lineWidth = 1.75;
          ctx.beginPath();
          ctx.arc(px, py, 3.6, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();

          ctx.font = '700 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
          const tw = ctx.measureText(tag).width + 6;
          const bx = Math.max(padLeft + 2, Math.min(padLeft + plotW - tw - 2, px - tw / 2));
          const offsetY = pat.direction === 'LONG' ? 11 : -11;
          const labelY = reserveNonOverlappingTagY(bx, tw, py + offsetY, 12, pat.direction === 'LONG');

          ctx.fillStyle = 'rgba(11, 14, 17, 0.85)';
          drawRoundedRect(ctx, bx, labelY - 6, tw, 12, 2);
          ctx.fill();

          ctx.fillStyle = patColor;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(tag, bx + tw / 2, labelY + 0.5);
        };
        drawPivotNode(x1, y1, 'P1');
        drawPivotNode(x2, y2, `P2 · ${pat.score}`);
      }
    }

    ctx.restore(); // unclip price pane

    // 7 & 8 (Right-Axis Badges Only — drawn unclipped on right axis with guaranteed zero overlap!)
    for (let i = 0; i < resolvedBadges.length; i++) {
      const b = resolvedBadges[i];
      const bx = padLeft + plotW + 1;
      const bw = padRight - 2;
      const halfH = b.halfH;
      ctx.fillStyle = b.color;
      ctx.globalAlpha = b.subtle ? 0.82 : 0.98;
      drawRoundedRect(ctx, bx, b.y - halfH, bw, halfH * 2, 2);
      ctx.fill();
      ctx.globalAlpha = 1;

      if (b.kind === 'last') {
        ctx.fillStyle = '#0b0e11';
        ctx.font = '700 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      } else {
        ctx.fillStyle = b.color === '#f8fafc' ? '#0b0e11' : '#ffffff';
        ctx.font = '700 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      }
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(b.text, bx + 4, b.y + 0.5);
    }

    // 10. Optional Single Oscillator Sub-Pane (RSI or MACD) — strictly clipped with dedicated header clearance
    if (hasOscillator && indicators.oscillator) {
      const osc = indicators.oscillator;
      const oscHeaderH = 13;
      const oscPlotTop = oscTop + oscHeaderH;
      const oscPlotH = Math.max(22, oscHeight - oscHeaderH);

      ctx.strokeStyle = 'rgba(132, 142, 156, 0.2)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padLeft, Math.round(oscTop - 4.5) + 0.5);
      ctx.lineTo(padLeft + plotW, Math.round(oscTop - 4.5) + 0.5);
      ctx.stroke();

      // Label sits in its dedicated header strip above oscPlotTop (never overlapping MACD/RSI bars or lines)
      ctx.font = '600 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
      const labelW = ctx.measureText(osc.label).width + 8;
      ctx.fillStyle = 'rgba(11, 14, 17, 0.88)';
      drawRoundedRect(ctx, padLeft + 2, oscTop, labelW, 11, 2);
      ctx.fill();
      ctx.fillStyle = BINANCE_AXIS_TEXT;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(osc.label, padLeft + 5, oscTop + 1);

      if (osc.type === 'rsi') {
        const yOsc = (v) => oscPlotTop + ((100 - Math.max(0, Math.min(100, v))) / 100) * oscPlotH;
        const ob = osc.overbought ?? 70;
        const os = osc.oversold ?? 30;
        [ob, 50, os].forEach((lvl) => {
          const ly = Math.round(yOsc(lvl)) + 0.5;
          ctx.strokeStyle = lvl === 50 ? 'rgba(132, 142, 156, 0.1)' : 'rgba(132, 142, 156, 0.2)';
          ctx.setLineDash([3, 3]);
          ctx.beginPath();
          ctx.moveTo(padLeft, ly);
          ctx.lineTo(padLeft + plotW, ly);
          ctx.stroke();
          ctx.setLineDash([]);
          if (lvl !== 50) {
            ctx.fillStyle = BINANCE_AXIS_TEXT;
            ctx.textAlign = 'left';
            ctx.textBaseline = 'middle';
            ctx.fillText(String(lvl), padLeft + plotW + 6, ly);
          }
        });

        ctx.save();
        ctx.beginPath();
        ctx.rect(padLeft, oscPlotTop - 1, plotW, oscPlotH + 2);
        ctx.clip();

        ctx.strokeStyle = '#a855f7';
        ctx.lineWidth = 1.35;
        ctx.beginPath();
        let started = false;
        for (let i = drawStart; i <= drawEnd; i++) {
          const v = osc.series[i];
          if (v === null || v === undefined) continue;
          const x = xOf(i);
          const y = yOsc(v);
          if (!started) {
            ctx.moveTo(x, y);
            started = true;
          } else {
            ctx.lineTo(x, y);
          }
        }
        ctx.stroke();
        ctx.restore();
      } else if (osc.type === 'efficiency_ratio') {
        const yEr = (v) => oscPlotTop + (1 - Math.max(0, Math.min(1, v))) * oscPlotH;
        const thr = Math.max(0.05, Math.min(0.95, Number(osc.threshold ?? 0.30)));
        const thrY = Math.round(yEr(thr)) + 0.5;
        const bottomErY = oscPlotTop + oscPlotH;
        const hasHyst = Boolean(osc.hysteresisEnabled && Number.isFinite(Number(osc.disableThreshold)) && Number(osc.disableThreshold) < thr);
        const disableThr = hasHyst ? Math.max(0.05, Math.min(thr - 0.01, Number(osc.disableThreshold))) : 0;
        const disableY = hasHyst ? Math.round(yEr(disableThr)) + 0.5 : thrY;

        if (hasHyst) {
          // Faint amber hysteresis deadband between disableThr and thr
          ctx.fillStyle = 'rgba(245, 158, 11, 0.11)';
          ctx.fillRect(padLeft, thrY, plotW, Math.max(0, disableY - thrY));
          // Subtle chop-zone band below disableThr
          ctx.fillStyle = 'rgba(246, 70, 93, 0.045)';
          ctx.fillRect(padLeft, disableY, plotW, Math.max(0, bottomErY - disableY));
        } else {
          // Subtle chop-zone band below threshold
          ctx.fillStyle = 'rgba(245, 158, 11, 0.055)';
          ctx.fillRect(padLeft, thrY, plotW, Math.max(0, bottomErY - thrY));
        }

        // 1.0, threshold, optional hysteresis disable threshold, and 0.0 horizontal guides + right-axis labels
        const erGuides = [
          { lvl: 1.0, color: 'rgba(132, 142, 156, 0.1)', textColor: BINANCE_AXIS_TEXT, label: '1.0', dashed: false },
          { lvl: thr, color: 'rgba(240, 185, 11, 0.65)', textColor: '#f0b90b', label: thr.toFixed(2), dashed: true },
          ...(hasHyst ? [{ lvl: disableThr, color: 'rgba(245, 158, 11, 0.5)', textColor: '#f59e0b', label: disableThr.toFixed(2), dashed: true }] : []),
          { lvl: 0.0, color: 'rgba(132, 142, 156, 0.1)', textColor: BINANCE_AXIS_TEXT, label: '0.0', dashed: false },
        ];
        ctx.font = '500 9px ui-monospace, SFMono-Regular, Menlo, monospace';
        for (let g = 0; g < erGuides.length; g++) {
          const guide = erGuides[g];
          const ly = Math.round(yEr(guide.lvl)) + 0.5;
          ctx.strokeStyle = guide.color;
          ctx.lineWidth = guide.dashed ? 1.1 : 1;
          ctx.setLineDash(guide.dashed ? [3, 3] : []);
          ctx.beginPath();
          ctx.moveTo(padLeft, ly);
          ctx.lineTo(padLeft + plotW, ly);
          ctx.stroke();
          ctx.setLineDash([]);

          ctx.fillStyle = guide.textColor;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(guide.label, padLeft + plotW + 6, ly);
        }

        ctx.save();
        ctx.beginPath();
        ctx.rect(padLeft, oscPlotTop - 1, plotW, oscPlotH + 2);
        ctx.clip();

        // Translucent trend fill above threshold & directional color-segmented ER curve
        for (let i = Math.max(drawStart + 1, 1); i <= drawEnd; i++) {
          const prevV = osc.series?.[i - 1];
          const currV = osc.series?.[i];
          if (prevV === null || prevV === undefined || currV === null || currV === undefined) continue;
          const x1 = xOf(i - 1);
          const y1 = yEr(prevV);
          const x2 = xOf(i);
          const y2 = yEr(currV);
          const dir = osc.dirs?.[i] ?? 0;
          const isTrend = currV >= thr;
          const segColor = isTrend ? (dir < 0 ? BINANCE_DOWN : BINANCE_UP) : '#848e9c';

          if (isTrend || prevV >= thr) {
            ctx.fillStyle = dir < 0 ? 'rgba(246, 70, 93, 0.13)' : 'rgba(14, 203, 129, 0.13)';
            ctx.beginPath();
            ctx.moveTo(x1, Math.min(y1, thrY));
            ctx.lineTo(x2, Math.min(y2, thrY));
            ctx.lineTo(x2, thrY);
            ctx.lineTo(x1, thrY);
            ctx.closePath();
            ctx.fill();
          }

          ctx.strokeStyle = segColor;
          ctx.lineWidth = isTrend ? 1.5 : 1.15;
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
        }
        ctx.restore();
      } else if (osc.type === 'macd') {
        let maxAbs = 0;
        for (let i = start; i <= end; i++) {
          const a = Math.abs(osc.macdLine[i] || 0);
          const b = Math.abs(osc.signalLine[i] || 0);
          const h = Math.abs(osc.histogram[i] || 0);
          if (a > maxAbs) maxAbs = a;
          if (b > maxAbs) maxAbs = b;
          if (h > maxAbs) maxAbs = h;
        }
        const bound = Math.max(1e-9, maxAbs * 1.15);
        const zeroY = oscPlotTop + oscPlotH / 2;
        const yMacd = (v) => zeroY - (v / bound) * (oscPlotH / 2 - 2);

        ctx.save();
        ctx.beginPath();
        ctx.rect(padLeft, oscPlotTop - 1, plotW, oscPlotH + 2);
        ctx.clip();

        ctx.strokeStyle = 'rgba(132, 142, 156, 0.18)';
        ctx.beginPath();
        ctx.moveTo(padLeft, Math.round(zeroY) + 0.5);
        ctx.lineTo(padLeft + plotW, Math.round(zeroY) + 0.5);
        ctx.stroke();

        for (let i = drawStart; i <= drawEnd; i++) {
          const h = osc.histogram[i];
          if (h === null || h === undefined) continue;
          const prevH = i > 0 ? osc.histogram[i - 1] : null;
          const pbcState = osc.pbcStates?.[i] || null;
          const barStyle = getMacdHistogramBarStyle(h, prevH, pbcState);
          const x = xOf(i);
          const yh = yMacd(h);
          const rawH = Math.abs(yh - zeroY);
          const barH = Math.max(barStyle.cap ? 2.5 : 1, rawH);
          const barTop = h >= 0 ? zeroY - barH : zeroY;
          ctx.fillStyle = barStyle.fill;
          ctx.fillRect(x - bodyW / 2, barTop, bodyW, barH);
          if (barStyle.cap) {
            ctx.fillStyle = barStyle.cap;
            const capH = Math.min(2, barH);
            const capY = h >= 0 ? barTop : barTop + barH - capH;
            ctx.fillRect(x - bodyW / 2, capY, bodyW, capH);
          }
        }

        const drawOscLine = (arr, color) => {
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.25;
          ctx.beginPath();
          let started = false;
          for (let i = drawStart; i <= drawEnd; i++) {
            const v = arr[i];
            if (v === null || v === undefined) continue;
            const x = xOf(i);
            const y = yOscOrMacd(v);
            if (!started) {
              ctx.moveTo(x, y);
              started = true;
            } else {
              ctx.lineTo(x, y);
            }
          }
          ctx.stroke();
        };
        const yOscOrMacd = (v) => yMacd(v);
        drawOscLine(osc.macdLine, '#f0b90b');
        drawOscLine(osc.signalLine, '#e040fb');

        // 10b. Mirror P1 -> P2 Divergence / Convergence Line Directly on MACD Sub-Pane
        if (showDivConv && activeDivConvPattern?.pivot1 && activeDivConvPattern?.pivot2) {
          const pat = activeDivConvPattern;
          const i1 = pat.pivot1.index;
          const i2 = pat.pivot2.index;
          const m1 = Number.isFinite(osc.macdLine[i1]) ? osc.macdLine[i1] : pat.pivot1.macd;
          const m2 = Number.isFinite(osc.macdLine[i2]) ? osc.macdLine[i2] : pat.pivot2.macd;
          if (Number.isFinite(m1) && Number.isFinite(m2) && i2 >= drawStart && i1 <= drawEnd) {
            const patColor =
              pat.category === 'convergence'
                ? '#a855f7'
                : pat.direction === 'LONG'
                  ? BINANCE_UP
                  : BINANCE_DOWN;
            const x1 = xOf(i1);
            const y1 = yMacd(m1);
            const x2 = xOf(i2);
            const y2 = yMacd(m2);

            ctx.strokeStyle = patColor;
            ctx.lineWidth = 1.75;
            ctx.setLineDash([4, 3]);
            ctx.beginPath();
            ctx.moveTo(x1, y1);
            ctx.lineTo(x2, y2);
            ctx.stroke();
            ctx.setLineDash([]);

            [
              [x1, y1],
              [x2, y2],
            ].forEach(([px, py]) => {
              ctx.fillStyle = '#0b0e11';
              ctx.strokeStyle = patColor;
              ctx.lineWidth = 1.6;
              ctx.beginPath();
              ctx.arc(px, py, 3, 0, Math.PI * 2);
              ctx.fill();
              ctx.stroke();
            });
          }
        }
        ctx.restore();
      }
    }

    ctx.restore();

    // Keep hover candle synced smoothly under stationary cursor during trackpad/kinetic pan!
    if (hoverStateRef.current.active && scaleRef.current) {
      const relX = hoverStateRef.current.x - padLeft;
      if (relX >= 0 && relX <= plotW) {
        hoverStateRef.current.idx = Math.max(
          0,
          Math.min(n - 1, Math.floor(floatStart + relX / Math.max(0.5, slotW)))
        );
      }
    }

    // Sync top stats overlay & crosshair overlay after base repaint
    updateStatsOverlayDOM(hoverStateRef.current.active ? hoverStateRef.current.idx : candles.length - 1);
    paintOverlay();
  }, [
    candles,
    containerWidth,
    activeChartHeight,
    layout,
    indicators,
    disabledOverlays,
    showMarkers,
    showDivConv,
    activeDivConvPattern,
    markers,
    hasOscillator,
    interval,
    trade?.pnl,
    updateStatsOverlayDOM,
    paintOverlay,
  ]);

  paintBaseRef.current = paintBase;

  // Trigger Base Canvas Paint on structural data/layout changes
  useEffect(() => {
    paintBase();
  }, [paintBase, viewRange, isFullscreen]);

  // Sync imperative top stats overlay immediately when candles, indicators, or oscillator pane mount/change
  useEffect(() => {
    if (candles.length === 0) return;
    const hv = hoverStateRef.current;
    updateStatsOverlayDOM(hv.active ? hv.idx : candles.length - 1);
  }, [candles, indicators, showDivConv, showOscillator, updateStatsOverlayDOM]);

  // Cancel pending RAFs on unmount
  useEffect(() => {
    return () => {
      if (rafIdRef.current) cancelAnimationFrame(rafIdRef.current);
      if (viewRangeRafRef.current) cancelAnimationFrame(viewRangeRafRef.current);
      if (panRafRef.current) cancelAnimationFrame(panRafRef.current);
      if (inertiaRafRef.current) cancelAnimationFrame(inertiaRafRef.current);
      if (zoomAnimRafRef.current) cancelAnimationFrame(zoomAnimRafRef.current);
    };
  }, []);

  // Schedule 60fps overlay repaint + direct DOM stats overlay update
  const scheduleHoverFrame = useCallback(() => {
    if (rafIdRef.current) return;
    rafIdRef.current = requestAnimationFrame(() => {
      rafIdRef.current = 0;
      const hv = hoverStateRef.current;
      updateStatsOverlayDOM(hv.active ? hv.idx : candles.length - 1);
      paintOverlay();
    });
  }, [candles.length, updateStatsOverlayDOM, paintOverlay]);

  const candlesLenRef = useRef(candles.length);
  candlesLenRef.current = candles.length;
  const handleZoomRef = useRef(handleZoom);
  handleZoomRef.current = handleZoom;
  const handleResetViewRef = useRef(handleResetView);
  handleResetViewRef.current = handleResetView;
  const scheduleHoverFrameRef = useRef(scheduleHoverFrame);
  scheduleHoverFrameRef.current = scheduleHoverFrame;
  const applyFloatViewportRef = useRef(applyFloatViewport);
  applyFloatViewportRef.current = applyFloatViewport;
  const stopInertiaRef = useRef(stopInertia);
  stopInertiaRef.current = stopInertia;
  const stopZoomAnimRef = useRef(stopZoomAnim);
  stopZoomAnimRef.current = stopZoomAnim;

  const recordVelocitySample = useCallback((clientX) => {
    const now = performance.now();
    const arr = velocitySamplesRef.current;
    arr.push({ x: clientX, t: now });
    while (arr.length > 6 || (arr.length > 2 && now - arr[0].t > 90)) {
      arr.shift();
    }
  }, []);

  const launchKineticInertia = useCallback(() => {
    stopInertiaRef.current?.();
    const arr = velocitySamplesRef.current;
    velocitySamplesRef.current = [];
    if (arr.length < 2) return;
    const now = performance.now();
    const last = arr[arr.length - 1];
    if (now - last.t > 75) return;
    let first = arr[0];
    for (let i = 0; i < arr.length - 1; i++) {
      if (last.t - arr[i].t <= 85) {
        first = arr[i];
        break;
      }
    }
    const dt = last.t - first.t;
    if (dt < 6) return;
    const vxPxPerMs = (last.x - first.x) / dt;
    if (Math.abs(vxPxPerMs) < 0.08) return;

    const slotW = Math.max(2, scaleRef.current?.slotW || 8);
    let velBarsPerMs = Math.max(-0.28, Math.min(0.28, -vxPxPerMs / slotW));
    let prevTs = now;

    const tick = (ts) => {
      const n = candlesLenRef.current;
      const curSlotW = Math.max(2, scaleRef.current?.slotW || 8);
      if (n === 0 || Math.abs(velBarsPerMs * curSlotW) < 0.015) {
        inertiaRafRef.current = 0;
        return;
      }
      const frameDt = Math.min(34, Math.max(4, ts - prevTs));
      prevTs = ts;

      const cur = floatViewRef.current;
      const maxStart = Math.max(0, n - cur.span);
      const rawNextStart = cur.start + velBarsPerMs * frameDt;
      const clampedStart = Math.max(0, Math.min(maxStart, rawNextStart));

      applyFloatViewportRef.current?.({ start: clampedStart, span: cur.span }, n);

      if ((rawNextStart <= 0 && velBarsPerMs < 0) || (rawNextStart >= maxStart && velBarsPerMs > 0)) {
        if (rawNextStart <= 0) loadOlderCandlesRef.current?.();
        inertiaRafRef.current = 0;
        return;
      }

      velBarsPerMs *= Math.pow(0.925, frameDt / 16.667);
      inertiaRafRef.current = requestAnimationFrame(tick);
    };
    inertiaRafRef.current = requestAnimationFrame(tick);
  }, []);

  const handleMouseDown = useCallback(
    (e) => {
      if (candlesLenRef.current === 0) return;
      stopInertiaRef.current?.();
      stopZoomAnimRef.current?.();
      const sc = scaleRef.current;
      velocitySamplesRef.current = [];
      recordVelocitySample(e.clientX);
      dragRef.current = {
        active: true,
        startX: e.clientX,
        origStart: floatViewRef.current.start,
        origSpan: floatViewRef.current.span || Math.max(1, viewRangeRef.current.end - viewRangeRef.current.start + 1),
        origSlotW: Math.max(2, sc?.slotW || 8),
      };
    },
    [recordVelocitySample]
  );

  const handleMouseMove = useCallback(
    (e) => {
      const sc = scaleRef.current;
      const canvas = overlayCanvasRef.current;
      const n = candlesLenRef.current;
      if (!sc || !canvas || n === 0) return;

      const rect = canvas.getBoundingClientRect();
      const localX = e.clientX - rect.left;
      const localY = e.clientY - rect.top;

      if (dragRef.current.active) {
        userNavigatedRef.current = true;
        recordVelocitySample(e.clientX);
        const dx = e.clientX - dragRef.current.startX;
        const barsDelta = -dx / Math.max(2, dragRef.current.origSlotW);
        const rawStart = dragRef.current.origStart + barsDelta;
        if (rawStart <= 0 && barsDelta <= 0) {
          loadOlderCandlesRef.current?.();
        }
        applyFloatViewportRef.current?.(
          { start: rawStart, span: dragRef.current.origSpan },
          n
        );
      }

      const activeSc = scaleRef.current || sc;
      const relX = localX - activeSc.padLeft;
      if (relX >= 0 && relX <= activeSc.plotW && localY >= 0 && localY <= activeChartHeight) {
        const idx = Math.max(
          0,
          Math.min(n - 1, Math.floor(floatViewRef.current.start + relX / Math.max(0.5, activeSc.slotW)))
        );
        hoverStateRef.current = { active: true, idx, x: localX, y: localY };
      } else {
        hoverStateRef.current = { active: false, idx: -1, x: 0, y: 0 };
      }
      scheduleHoverFrame();
    },
    [activeChartHeight, scheduleHoverFrame, recordVelocitySample]
  );

  const handleMouseUp = useCallback(() => {
    if (dragRef.current.active) {
      dragRef.current.active = false;
      launchKineticInertia();
    }
  }, [launchKineticInertia]);

  const handleMouseLeave = useCallback(() => {
    if (dragRef.current.active) {
      dragRef.current.active = false;
      launchKineticInertia();
    }
    hoverStateRef.current = { active: false, idx: -1, x: 0, y: 0 };
    scheduleHoverFrame();
  }, [scheduleHoverFrame, launchKineticInertia]);

  // Native non-passive Touch (1-finger sub-pixel pan + flick inertia, 2-finger pinch-to-zoom, tap/hold crosshair, double-tap zoom)
  // & Wheel/Trackpad (pinch zoom, Shift+scroll zoom, 2-finger sub-pixel horizontal pan) gesture engine
  const hasCanvasMounted = !(loading && candles.length === 0) && !(error && candles.length === 0);
  useEffect(() => {
    const canvas = overlayCanvasRef.current;
    if (!canvas || !hasCanvasMounted) return undefined;

    const getTouchDist = (t1, t2) => Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);

    const setHoverAtClientPoint = (clientX, clientY) => {
      const sc = scaleRef.current;
      const n = candlesLenRef.current;
      if (!sc || n === 0) return -1;
      const rect = canvas.getBoundingClientRect();
      const localX = clientX - rect.left;
      const localY = clientY - rect.top;
      const relX = localX - sc.padLeft;
      if (relX >= 0 && relX <= sc.plotW && localY >= 0 && localY <= activeChartHeight) {
        const idx = Math.max(
          0,
          Math.min(n - 1, Math.floor(floatViewRef.current.start + relX / Math.max(0.5, sc.slotW)))
        );
        hoverStateRef.current = { active: true, idx, x: localX, y: localY };
        scheduleHoverFrameRef.current();
        return idx;
      }
      return -1;
    };

    const startPinch = (t1, t2) => {
      stopInertiaRef.current?.();
      stopZoomAnimRef.current?.();
      velocitySamplesRef.current = [];
      const sc = scaleRef.current;
      const rect = canvas.getBoundingClientRect();
      const midX = (t1.clientX + t2.clientX) / 2;
      const dist = Math.max(12, getTouchDist(t1, t2));
      const relMid = sc ? (midX - rect.left - sc.padLeft) / Math.max(1, sc.plotW) : 0.5;
      const g = touchGestureRef.current;
      if (g.holdTimer) {
        clearTimeout(g.holdTimer);
        g.holdTimer = 0;
      }
      g.mode = 'pinch';
      g.pinchStartDist = dist;
      g.pinchStartMidX = midX;
      g.pinchAnchorRatio = Math.max(0, Math.min(1, relMid));
      g.origStart = floatViewRef.current.start;
      g.origSpan = floatViewRef.current.span || Math.max(1, viewRangeRef.current.end - viewRangeRef.current.start + 1);
      g.origSlotW = Math.max(2, sc?.slotW || 8);
      hoverStateRef.current = { active: false, idx: -1, x: 0, y: 0 };
      scheduleHoverFrameRef.current();
    };

    const onTouchStart = (e) => {
      const n = candlesLenRef.current;
      if (n === 0) return;
      stopInertiaRef.current?.();
      stopZoomAnimRef.current?.();
      const g = touchGestureRef.current;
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
        const sc = scaleRef.current;
        velocitySamplesRef.current = [];
        recordVelocitySample(t.clientX);
        g.mode = 'undecided';
        g.startX = t.clientX;
        g.startY = t.clientY;
        g.origStart = floatViewRef.current.start;
        g.origSpan = floatViewRef.current.span || Math.max(1, viewRangeRef.current.end - viewRangeRef.current.start + 1);
        g.origSlotW = Math.max(2, sc?.slotW || 8);

        // Press-and-hold (260ms) enters smooth crosshair inspection scrub on mobile
        g.holdTimer = window.setTimeout(() => {
          g.holdTimer = 0;
          if (g.mode === 'undecided') {
            g.mode = 'crosshair';
            setHoverAtClientPoint(g.startX, g.startY);
          }
        }, 260);
      }
    };

    const onTouchMove = (e) => {
      const n = candlesLenRef.current;
      const sc = scaleRef.current;
      if (n === 0 || !sc) return;
      const g = touchGestureRef.current;

      // 2-Finger Sub-Pixel Pinch-to-Zoom + Simultaneous Midpoint Pan
      if (e.touches.length >= 2) {
        e.preventDefault();
        const t1 = e.touches[0];
        const t2 = e.touches[1];
        if (g.mode !== 'pinch') {
          startPinch(t1, t2);
          return;
        }
        userNavigatedRef.current = true;
        const currDist = Math.max(12, getTouchDist(t1, t2));
        const currMidX = (t1.clientX + t2.clientX) / 2;
        const zoomFactor = g.pinchStartDist / currDist;
        const nextSpan = Math.max(12, Math.min(n, g.origSpan * zoomFactor));
        const midPanBars = -(currMidX - g.pinchStartMidX) / Math.max(2, g.origSlotW);

        const nextFloat = computeAnchoredFloatZoom({
          currentStart: g.origStart,
          currentSpan: g.origSpan,
          nextSpan,
          anchorRatio: g.pinchAnchorRatio,
          panDeltaBars: midPanBars,
          totalBars: n,
          minSpan: 12,
        });
        if (nextFloat.start <= 0) {
          loadOlderCandlesRef.current?.();
        }
        applyFloatViewportRef.current?.(nextFloat, n);
        return;
      }

      if (e.touches.length === 1) {
        const t = e.touches[0];
        const dx = t.clientX - g.startX;
        const dy = t.clientY - g.startY;

        if (g.mode === 'crosshair') {
          e.preventDefault();
          setHoverAtClientPoint(t.clientX, t.clientY);
          return;
        }

        if (g.mode === 'undecided') {
          if (Math.hypot(dx, dy) < 6) return;
          if (g.holdTimer) {
            clearTimeout(g.holdTimer);
            g.holdTimer = 0;
          }
          // Favor horizontal chart pan; yield cleanly to native vertical page scroll
          if (Math.abs(dx) >= Math.abs(dy) * 0.75) {
            g.mode = 'pan';
            recordVelocitySample(t.clientX);
            hoverStateRef.current = { active: false, idx: -1, x: 0, y: 0 };
            scheduleHoverFrameRef.current();
          } else {
            g.mode = 'scroll';
            return;
          }
        }

        if (g.mode === 'pan') {
          e.preventDefault();
          userNavigatedRef.current = true;
          recordVelocitySample(t.clientX);
          const barsDelta = -dx / Math.max(2, g.origSlotW);
          const rawStart = g.origStart + barsDelta;
          if (rawStart <= 0 && barsDelta <= 0) {
            loadOlderCandlesRef.current?.();
          }
          applyFloatViewportRef.current?.(
            { start: rawStart, span: g.origSpan },
            n
          );
        }
      }
    };

    const onTouchEnd = (e) => {
      const g = touchGestureRef.current;
      if (g.holdTimer) {
        clearTimeout(g.holdTimer);
        g.holdTimer = 0;
      }

      // Smooth handoff when lifting 1 finger from a 2-finger pinch (zero jump)
      if (g.mode === 'pinch' && e.touches.length === 1) {
        const t = e.touches[0];
        const sc = scaleRef.current;
        velocitySamplesRef.current = [];
        recordVelocitySample(t.clientX);
        g.mode = 'pan';
        g.startX = t.clientX;
        g.startY = t.clientY;
        g.origStart = floatViewRef.current.start;
        g.origSpan = floatViewRef.current.span || Math.max(1, viewRangeRef.current.end - viewRangeRef.current.start + 1);
        g.origSlotW = Math.max(2, sc?.slotW || 8);
        return;
      }

      if (e.touches.length === 0) {
        if (g.mode === 'pan') {
          launchKineticInertia();
        } else if (g.mode === 'undecided' && e.changedTouches.length > 0) {
          const t = e.changedTouches[0];
          setHoverAtClientPoint(t.clientX, t.clientY);
        }
        g.mode = 'idle';
      }
    };

    const onWheel = (e) => {
      const n = candlesLenRef.current;
      const sc = scaleRef.current;
      if (n < 10 || !sc) return;

      // Trackpad pinch (ctrlKey/metaKey) or Shift+Scroll -> smooth cursor-anchored zoom
      if (e.ctrlKey || e.metaKey || e.shiftKey) {
        e.preventDefault();
        stopInertiaRef.current?.();
        const rect = canvas.getBoundingClientRect();
        const relX = e.clientX - rect.left - sc.padLeft;
        const anchorRatio =
          relX >= 0 && relX <= sc.plotW ? Math.max(0, Math.min(1, relX / sc.plotW)) : 0.5;
        const rawDy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
        const clampedDy = Math.max(-70, Math.min(70, rawDy));
        const zoomStep = Math.exp(clampedDy * 0.0026);
        handleZoomRef.current(zoomStep, anchorRatio, false);
        return;
      }

      // Horizontal 2-finger trackpad scroll -> butter-smooth sub-pixel panning (ZERO whole-bar quantization)
      if (Math.abs(e.deltaX) >= Math.abs(e.deltaY) * 0.65 && Math.abs(e.deltaX) > 0.2) {
        e.preventDefault();
        stopInertiaRef.current?.();
        stopZoomAnimRef.current?.();
        userNavigatedRef.current = true;
        const rawDx = e.deltaMode === 1 ? e.deltaX * 16 : e.deltaX;
        const barsDelta = rawDx / Math.max(2, sc.slotW);
        const cur = floatViewRef.current;
        const rawNextStart = cur.start + barsDelta;
        if (rawNextStart <= 0 && barsDelta < 0) {
          loadOlderCandlesRef.current?.();
        }
        applyFloatViewportRef.current?.({ start: rawNextStart, span: cur.span }, n);
      }
    };

    canvas.addEventListener('touchstart', onTouchStart, { passive: false });
    canvas.addEventListener('touchmove', onTouchMove, { passive: false });
    canvas.addEventListener('touchend', onTouchEnd, { passive: true });
    canvas.addEventListener('touchcancel', onTouchEnd, { passive: true });
    canvas.addEventListener('wheel', onWheel, { passive: false });

    return () => {
      const g = touchGestureRef.current;
      if (g.holdTimer) {
        clearTimeout(g.holdTimer);
        g.holdTimer = 0;
      }
      canvas.removeEventListener('touchstart', onTouchStart);
      canvas.removeEventListener('touchmove', onTouchMove);
      canvas.removeEventListener('touchend', onTouchEnd);
      canvas.removeEventListener('touchcancel', onTouchEnd);
      canvas.removeEventListener('wheel', onWheel);
    };
  }, [hasCanvasMounted, activeChartHeight, isFullscreen, recordVelocitySample, launchKineticInertia]);

  const chartContent = (
    <div
      className={cn(
        'bg-[#0b0e11] overflow-hidden shadow-md select-none min-w-0 transition-all duration-200',
        isFullscreen
          ? 'flex-1 min-h-0 flex flex-col rounded-none sm:rounded-xl border-0 sm:border sm:border-[#2b3139]'
          : 'rounded-xl border border-[#2b3139] shrink-0',
        className
      )}
      data-testid="trade-candlestick-chart"
    >
      {/* Compact Non-Overlapping Binance-style Header Toolbar */}
      <div className="px-2.5 sm:px-3 py-1.5 border-b border-[#1e2329] bg-[#161a1e] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1.5 sm:gap-2 min-w-0 shrink-0">
        {/* Top/Left Identity Row: Symbol & Mobile Quick Actions (never squeezed or overlapped by intervals) */}
        <div className="flex items-center justify-between sm:justify-start gap-2 min-w-0 shrink-0 sm:max-w-[34%]">
          <div className="flex items-center gap-1.5 min-w-0">
            <CandlestickChart size={14} className="text-[#f0b90b] shrink-0" />
            <span className="font-mono font-bold text-xs text-[#eaecef] tracking-tight truncate">
              {cleanSymbol || 'Chart'}
            </span>
            {contextLabel && (
              <span className="hidden md:inline text-[10px] font-mono text-[#848e9c] truncate">
                · {contextLabel}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1 sm:hidden shrink-0">
            <button
              type="button"
              onClick={() => setIsFullscreen((v) => !v)}
              className={cn(
                'p-1 rounded-md border transition-colors cursor-pointer shrink-0',
                isFullscreen
                  ? 'bg-[#f0b90b]/15 border-[#f0b90b]/45 text-[#f0b90b]'
                  : 'border-[#2b3139] text-[#848e9c] hover:text-[#eaecef] hover:bg-[#2b3139]'
              )}
              aria-label="Toggle full screen chart view"
              aria-pressed={isFullscreen}
              title={isFullscreen ? 'Exit full screen' : 'Full screen chart'}
            >
              {isFullscreen ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
            </button>
            {onClose && !isFullscreen && (
              <button
                type="button"
                onClick={onClose}
                className="p-1 rounded-md border border-[#2b3139] text-[#848e9c] hover:text-[#eaecef] hover:bg-[#2b3139] transition-colors cursor-pointer shrink-0"
                aria-label="Close chart"
                title="Hide chart"
              >
                <X size={13} />
              </button>
            )}
          </div>
        </div>

        {/* Intervals + Right Controls (single scrollable row on mobile so chart stays tall; clean wrap on desktop) */}
        <div className="flex items-center gap-1.5 flex-nowrap sm:flex-wrap overflow-x-auto no-scrollbar sm:justify-end min-w-0">
          <div className="inline-flex items-center gap-0.5 bg-[#0b0e11] border border-[#2b3139] rounded-md p-0.5 shrink-0">
            {visibleQuickIntervals.map((tf) => {
              const isExecTf = tf === strategyExecutionInterval;
              const scanTf = String(effectiveConfig?.scan_interval || '').trim().toLowerCase();
              const tfTitle = isExecTf
                ? scanTf && scanTf !== tf
                  ? `${tf} · Main execution timeframe (scan: ${scanTf})`
                  : `${tf} · Main execution timeframe`
                : `Switch chart to ${tf}`;
              return (
                <button
                  key={tf}
                  type="button"
                  onClick={() => setIntervalState(tf)}
                  title={tfTitle}
                  className={cn(
                    'relative inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold transition-colors cursor-pointer shrink-0',
                    interval === tf
                      ? 'bg-[#2b3139] text-[#f0b90b]'
                      : isExecTf
                        ? 'text-[#eaecef] hover:text-[#f0b90b]'
                        : 'text-[#848e9c] hover:text-[#eaecef]'
                  )}
                >
                  <span>{tf}</span>
                  {isExecTf && (
                    <span
                      className="w-1 h-1 rounded-full bg-[#f0b90b] shrink-0"
                      aria-hidden="true"
                    />
                  )}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => setShowMarkers((v) => !v)}
            className={cn(
              'inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px] font-mono font-semibold transition-colors cursor-pointer shrink-0',
              showMarkers
                ? 'bg-[#f0b90b]/12 border-[#f0b90b]/40 text-[#f0b90b]'
                : 'bg-[#0b0e11] border-[#2b3139] text-[#848e9c] hover:text-[#eaecef]'
            )}
            title="Toggle Entry / Exit / SL / TP markers"
            aria-pressed={showMarkers}
          >
            {showMarkers ? <Eye size={11} /> : <EyeOff size={11} />}
            <span>Markers</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setShowDivConv((v) => {
                const next = !v;
                if (next) {
                  setShowOscillator(true);
                  setErPaneOverride(false);
                }
                return next;
              });
            }}
            data-testid="chart-div-conv-toggle"
            className={cn(
              'inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px] font-mono font-semibold transition-colors cursor-pointer shrink-0',
              showDivConv
                ? 'bg-purple-500/15 border-purple-400/50 text-purple-300'
                : 'bg-[#0b0e11] border-[#2b3139] text-[#848e9c] hover:text-[#eaecef]'
            )}
            title="Visualize MACD Divergence & Convergence P1→P2 lines on Price and MACD panes"
            aria-pressed={showDivConv}
          >
            <GitCompareArrows size={11} />
            <span>Div/Conv</span>
          </button>

          <button
            type="button"
            onClick={() => {
              const next = !showNoiseBand;
              setNoiseBandOverride(next);
              if (next) {
                setDisabledOverlays((prev) => {
                  const updated = { ...prev };
                  for (const key of Object.keys(updated)) {
                    if (key.startsWith('nb-')) delete updated[key];
                  }
                  return updated;
                });
              }
            }}
            data-testid="chart-noise-band-toggle"
            className={cn(
              'inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px] font-mono font-semibold transition-colors cursor-pointer shrink-0',
              showNoiseBand
                ? 'bg-cyan-500/15 border-cyan-400/50 text-cyan-300'
                : 'bg-[#0b0e11] border-[#2b3139] text-[#848e9c] hover:text-[#eaecef]'
            )}
            title="Toggle Volatility Noise Band (Upper / Anchor / Lower) overlay on price chart"
            aria-pressed={showNoiseBand}
          >
            <span>NB</span>
          </button>

          <button
            type="button"
            onClick={() => {
              const next = !showErPane;
              setErPaneOverride(next);
              if (next) {
                setShowOscillator(true);
                setShowDivConv(false);
              }
            }}
            data-testid="chart-er-toggle"
            className={cn(
              'inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px] font-mono font-semibold transition-colors cursor-pointer shrink-0',
              showErPane && showOscillator
                ? 'bg-[#0ecb81]/15 border-[#0ecb81]/50 text-[#0ecb81]'
                : strategyUsesEr
                  ? 'bg-[#0b0e11] border-[#0ecb81]/30 text-[#848e9c] hover:text-[#eaecef]'
                  : 'bg-[#0b0e11] border-[#2b3139] text-[#848e9c] hover:text-[#eaecef]'
            )}
            title="Toggle Kaufman Efficiency Ratio (ER) 0–1 trend vs. chop sub-pane"
            aria-pressed={showErPane && showOscillator}
          >
            <span>ER</span>
          </button>

          {!isFullscreen && (
            <div
              className="inline-flex items-center gap-0.5 bg-[#0b0e11] border border-[#2b3139] rounded-md p-0.5 shrink-0"
              role="group"
              aria-label="Chart height"
            >
              {HEIGHT_PRESETS.map((preset) => {
                const isSelected = Math.abs(chartHeight - preset.px) <= 18;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => updateHeight(preset.px)}
                    className={cn(
                      'px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold transition-colors cursor-pointer',
                      isSelected
                        ? 'bg-[#2b3139] text-[#eaecef]'
                        : 'text-[#848e9c] hover:text-[#eaecef]'
                    )}
                    title={`Set chart height to ${preset.px}px`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          )}

          <div className="inline-flex items-center gap-0.5 bg-[#0b0e11] border border-[#2b3139] rounded-md p-0.5 shrink-0">
            <button
              type="button"
              onClick={() => handleZoom(0.75, null, true)}
              className="p-1 text-[#848e9c] hover:text-[#eaecef] rounded cursor-pointer"
              title="Zoom in"
              aria-label="Zoom in"
            >
              <ZoomIn size={12} />
            </button>
            <button
              type="button"
              onClick={() => handleZoom(1.33, null, true)}
              className="p-1 text-[#848e9c] hover:text-[#eaecef] rounded cursor-pointer"
              title="Zoom out"
              aria-label="Zoom out"
            >
              <ZoomOut size={12} />
            </button>
            <button
              type="button"
              onClick={handleResetView}
              className="p-1 text-[#848e9c] hover:text-[#eaecef] rounded cursor-pointer"
              title="Reset zoom"
              aria-label="Reset zoom"
            >
              <RotateCcw size={11} />
            </button>
            <button
              type="button"
              onClick={() => setRefreshTick((t) => t + 1)}
              className="p-1 text-[#848e9c] hover:text-[#eaecef] rounded cursor-pointer"
              title="Refresh candles"
              aria-label="Refresh candles"
            >
              <RefreshCw size={11} className={cn(loading && 'animate-spin')} />
            </button>
          </div>

          <button
            type="button"
            onClick={() => setIsFullscreen((v) => !v)}
            data-testid="chart-fullscreen-toggle"
            className={cn(
              'hidden sm:inline-flex items-center justify-center p-1 rounded-md border transition-colors cursor-pointer shrink-0',
              isFullscreen
                ? 'bg-[#f0b90b]/15 border-[#f0b90b]/45 text-[#f0b90b]'
                : 'bg-[#0b0e11] border-[#2b3139] text-[#848e9c] hover:text-[#eaecef] hover:bg-[#2b3139]'
            )}
            aria-label="Toggle full screen chart view"
            aria-pressed={isFullscreen}
            title={isFullscreen ? 'Exit full screen (Esc)' : 'Full screen chart'}
          >
            {isFullscreen ? <Minimize2 size={12} /> : <Maximize2 size={12} />}
          </button>

          {onClose && !isFullscreen && (
            <button
              type="button"
              onClick={onClose}
              className="hidden sm:inline-flex p-1 rounded-md border border-[#2b3139] text-[#848e9c] hover:text-[#eaecef] hover:bg-[#2b3139] transition-colors cursor-pointer shrink-0"
              aria-label="Close chart"
              title="Hide chart"
            >
              <X size={13} />
            </button>
          )}
        </div>
      </div>

      {/* Dedicated Non-Overlapping Binance OHLCV + Strategy Indicator Stats Band (never overlaps top candles!) */}
      {candles.length > 0 && (
        <div
          className="px-2.5 sm:px-3 py-1.5 border-b border-[#1e2329]/80 bg-[#0b0e11] flex flex-col gap-1 text-[10px] leading-tight font-mono tabular-nums shrink-0"
          data-testid="kline-stats-overlay"
        >
          {/* Row 1: Timestamp · Open · High · Low · Close · Change · Amplitude · Vol
              IMPORTANT: Ref-driven elements MUST stay childless in JSX so 60fps .textContent updates
              never detach React-managed text nodes (prevents NotFoundError: insertBefore on live ticks). */}
          <div className="flex items-center gap-x-2.5 gap-y-0.5 flex-nowrap sm:flex-wrap overflow-x-auto no-scrollbar whitespace-nowrap">
            <span ref={statTimeRef} className="text-[#848e9c] shrink-0" />
            <span className="text-[#848e9c] shrink-0">
              {'Open '}
              <strong ref={statORef} />
            </span>
            <span className="text-[#848e9c] shrink-0">
              {'High '}
              <strong ref={statHRef} />
            </span>
            <span className="text-[#848e9c] shrink-0">
              {'Low '}
              <strong ref={statLRef} />
            </span>
            <span className="text-[#848e9c] shrink-0">
              {'Close '}
              <strong ref={statCRef} />
            </span>
            <span className="text-[#848e9c] shrink-0">
              {'CHG '}
              <strong ref={statChgRef} />
            </span>
            <span className="hidden sm:inline text-[#848e9c] shrink-0">
              {'AMP '}
              <strong ref={statAmpRef} className="text-[#eaecef]" />
            </span>
            <span className="hidden md:inline text-[#848e9c] shrink-0">
              {'Vol '}
              <strong ref={statVolRef} className="text-[#eaecef]" />
            </span>
          </div>

          {/* Row 2: Strategy Indicator Values (clickable single-line legend toggles) */}
          <div className="flex items-center gap-1.5 flex-nowrap sm:flex-wrap overflow-x-auto no-scrollbar" data-testid="chart-indicators-legend">
            {indicators.overlays.map((ov) => {
              const enabled = !disabledOverlays[ov.id];
              return (
                <button
                  key={ov.id}
                  type="button"
                  onClick={() =>
                    setDisabledOverlays((prev) => ({ ...prev, [ov.id]: !prev[ov.id] }))
                  }
                  className={cn(
                    'inline-flex items-center gap-1 text-[9.5px] font-mono transition-opacity cursor-pointer bg-[#161a1e]/75 px-1.5 py-0.5 rounded border border-[#2b3139]/70 whitespace-nowrap shrink-0',
                    enabled ? 'opacity-100' : 'opacity-40 line-through'
                  )}
                  title={`Click to toggle ${ov.label}`}
                >
                  <span
                    className="w-1.5 h-1.5 rounded-full shrink-0"
                    style={{ backgroundColor: ov.color }}
                  />
                  <span style={{ color: ov.color }}>{ov.label}:</span>
                  <span
                    ref={(node) => {
                      if (node) indValRefs.current.set(ov.id, node);
                      else indValRefs.current.delete(ov.id);
                    }}
                    className="text-[#eaecef]/90"
                  />
                </button>
              );
            })}
            {indicators.oscillator && (
              <button
                type="button"
                onClick={() => setShowOscillator((v) => !v)}
                className={cn(
                  'inline-flex items-center gap-1 text-[9.5px] font-mono transition-opacity cursor-pointer bg-[#161a1e]/75 px-1.5 py-0.5 rounded border border-[#2b3139]/70 whitespace-nowrap shrink-0',
                  showOscillator ? 'opacity-100' : 'opacity-40 line-through'
                )}
                title={`Click to toggle ${indicators.oscillator.label} sub-pane`}
              >
                <span
                  className={cn(
                    'w-1.5 h-1.5 rounded-full shrink-0',
                    indicators.oscillator.type === 'efficiency_ratio' ? 'bg-[#0ecb81]' : 'bg-purple-400'
                  )}
                />
                <span
                  className={
                    indicators.oscillator.type === 'efficiency_ratio' ? 'text-[#0ecb81]' : 'text-purple-400'
                  }
                >
                  {indicators.oscillator.label}:
                </span>
                <span ref={oscValRef} className="text-[#eaecef]/90" />
              </button>
            )}
            {indicators.oscillator?.type === 'macd' && indicators.oscillator?.pbc && showOscillator && (
              <span
                data-testid="chart-macd-pbc-legend"
                className="inline-flex items-center gap-1.5 text-[9px] font-mono bg-[#161a1e]/75 px-1.5 py-0.5 rounded border border-[#2b3139]/70 text-[#848e9c] whitespace-nowrap shrink-0"
                title={`MACD PBC Histogram: Blue = Pullback, Cyan = LONG Entry (1–${indicators.oscillator.pbc.maxContinuation}b), Orange = SHORT Entry (1–${indicators.oscillator.pbc.maxContinuation}b), Purple = Late (>${indicators.oscillator.pbc.maxContinuation}b). Momentum bars shade bright/dim green & red.`}
              >
                <span className="inline-flex items-center gap-0.5 text-blue-400">
                  <span className="w-1.5 h-1.5 rounded-xs bg-blue-400/80" />
                  PB
                </span>
                {indicators.oscillator.pbc.entrySide !== 'SHORT' && (
                  <span className="inline-flex items-center gap-0.5 text-cyan-300">
                    <span className="w-1.5 h-1.5 rounded-xs bg-cyan-400" />
                    L
                  </span>
                )}
                {indicators.oscillator.pbc.entrySide !== 'LONG' && (
                  <span className="inline-flex items-center gap-0.5 text-orange-300">
                    <span className="w-1.5 h-1.5 rounded-xs bg-orange-400" />
                    S
                  </span>
                )}
                <span className="inline-flex items-center gap-0.5 text-purple-300">
                  <span className="w-1.5 h-1.5 rounded-xs bg-purple-400/75" />
                  Late
                </span>
              </span>
            )}
            {showDivConv && (
              activeDivConvPattern ? (
                <span
                  data-testid="chart-div-conv-badge"
                  title={activeDivConvPattern.description}
                  className={cn(
                    'inline-flex items-center gap-1.5 text-[9.5px] font-mono px-1.5 py-0.5 rounded bg-[#161a1e]/85 border whitespace-nowrap shrink-0',
                    activeDivConvPattern.category === 'convergence'
                      ? 'border-purple-400/40 text-purple-300'
                      : activeDivConvPattern.direction === 'LONG'
                        ? 'border-[#0ecb81]/40 text-[#0ecb81]'
                        : 'border-[#f6465d]/40 text-[#f6465d]'
                  )}
                >
                  <strong className="font-bold">
                    {activeDivConvPattern.shortLabel} · {activeDivConvPattern.score}
                  </strong>
                  {activeDivConvPattern.breakdown && (
                    <span className="hidden sm:inline text-[#848e9c]">
                      S{activeDivConvPattern.breakdown.slope} C{activeDivConvPattern.breakdown.confirmation} F{activeDivConvPattern.breakdown.freshness} P{activeDivConvPattern.breakdown.spacing}
                    </span>
                  )}
                </span>
              ) : (
                <span
                  data-testid="chart-div-conv-empty"
                  className="inline-flex items-center text-[9.5px] font-mono text-[#848e9c] bg-[#161a1e]/65 px-1.5 py-0.5 rounded whitespace-nowrap shrink-0"
                >
                  No active Div/Conv ({interval})
                </span>
              )
            )}
          </div>
        </div>
      )}

      {/* Dual-Canvas Chart Viewport with Generous All-Around Space */}
      <div className={cn('px-1.5 sm:px-2 py-1 bg-[#0b0e11] shrink-0', isFullscreen && 'flex-1 min-h-0 flex flex-col')}>
        <div
          ref={containerRef}
          className={cn('relative w-full bg-[#0b0e11]', isFullscreen && 'flex-1 min-h-[240px]')}
          style={isFullscreen ? undefined : { height: `${chartHeight}px` }}
        >
          {loading && candles.length === 0 ? (
            <div className="absolute inset-0 flex items-center justify-center gap-2 text-xs font-mono text-[#848e9c]">
              <Loader2 size={15} className="animate-spin text-[#f0b90b]" />
              <span>Loading {cleanSymbol} {interval} candles…</span>
            </div>
          ) : error && candles.length === 0 ? (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-xs font-mono text-[#848e9c] px-4 text-center">
              <AlertCircle size={16} className="text-[#f0b90b]" />
              <span>{error}</span>
              <button
                type="button"
                onClick={() => setRefreshTick((t) => t + 1)}
                className="px-2.5 py-1 rounded-md border border-[#2b3139] text-[#eaecef] hover:border-[#f0b90b]/60 cursor-pointer"
              >
                Retry
              </button>
            </div>
          ) : (
            <>
              {/* Non-blocking On-Demand Left-Scroll History Indicator */}
              {(loadingMore || historyNotice) && (
                <div
                  data-testid="chart-history-status"
                  className="pointer-events-none absolute top-2 left-4 z-10 inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border border-[#2b3139]/90 bg-[#161a1e]/90 backdrop-blur-xs text-[9.5px] font-mono text-[#eaecef] shadow-sm transition-opacity duration-200"
                >
                  {loadingMore ? (
                    <>
                      <Loader2 size={10} className="animate-spin text-[#f0b90b]" />
                      <span>Loading earlier candles…</span>
                    </>
                  ) : (
                    <span className="text-[#848e9c]">{historyNotice}</span>
                  )}
                </div>
              )}
              {/* Layer 1: Static Candles, Indicators, Volume & Markers */}
              <canvas
                ref={baseCanvasRef}
                className="block absolute inset-0 w-full h-full pointer-events-none"
                style={isFullscreen ? { width: '100%', height: '100%' } : { width: '100%', height: `${activeChartHeight}px` }}
              />
              {/* Layer 2: 60fps RAF Crosshair + Axis Price/Time Pills + Native Touch Pan/Pinch Gestures */}
              <canvas
                ref={overlayCanvasRef}
                className="block absolute inset-0 w-full h-full cursor-crosshair touch-pan-y"
                style={isFullscreen ? { width: '100%', height: '100%' } : { width: '100%', height: `${activeChartHeight}px` }}
                onMouseDown={handleMouseDown}
                onMouseMove={handleMouseMove}
                onMouseUp={handleMouseUp}
                onMouseLeave={handleMouseLeave}
                onDoubleClick={handleResetView}
                aria-label={`${cleanSymbol} ${interval} candlestick chart`}
              />
            </>
          )}
        </div>
      </div>

      {/* Bottom Smooth Height Drag-Resize Handle / Fullscreen Footer */}
      {isFullscreen ? (
        <div className="px-3 py-1.5 border-t border-[#1e2329] bg-[#161a1e] flex items-center justify-between text-[9.5px] font-mono text-[#848e9c] shrink-0">
          <span className="truncate">
            {candles.length} bars · {source || 'cache'} · Drag pan left for older history · Pinch / Shift+Scroll zoom
          </span>
          <span className="inline-flex items-center gap-2 shrink-0 ml-2">
            <span className="hidden sm:inline text-[#848e9c]/80">Esc to exit</span>
            <span className="tabular-nums">{activeChartHeight}px</span>
          </span>
        </div>
      ) : (
        <div
          onMouseDown={handleResizeStart}
          onTouchStart={handleResizeStart}
          role="separator"
          aria-orientation="horizontal"
          aria-label="Drag to resize chart height"
          title="Drag vertically to customize chart height"
          className={cn(
            'px-3 py-1 border-t border-[#1e2329] bg-[#161a1e] flex items-center justify-between text-[9.5px] font-mono text-[#848e9c] cursor-ns-resize transition-colors hover:bg-[#1e2329]',
            isResizing && 'bg-[#f0b90b]/15 text-[#f0b90b]'
          )}
        >
          <span className="truncate">
            {candles.length} bars · {source || 'cache'} · Drag pan · Pinch / Shift+Scroll zoom
          </span>
          <span className="inline-flex items-center gap-1 shrink-0 ml-2">
            <GripHorizontal size={12} />
            <span className="tabular-nums">{chartHeight}px</span>
          </span>
        </div>
      )}
    </div>
  );

  if (isFullscreen) {
    return (
      <Dialog.Root open={isFullscreen} onOpenChange={setIsFullscreen}>
        <Dialog.Portal>
          <Dialog.Overlay
            className={cn(
              'fixed inset-0 z-[10134] bg-black/80 backdrop-blur-sm transition-opacity duration-200',
              fullscreenEntered ? 'opacity-100' : 'opacity-0'
            )}
          />
          <Dialog.Content
            aria-describedby={undefined}
            className={cn(
              'fixed inset-0 z-[10135] p-0 sm:p-3 md:p-4 flex flex-col focus:outline-none transition-opacity duration-200 ease-out',
              fullscreenEntered ? 'opacity-100' : 'opacity-0'
            )}
          >
            <VisuallyHidden>
              <Dialog.Title>{cleanSymbol || 'Chart'} Fullscreen Candlestick Chart</Dialog.Title>
            </VisuallyHidden>
            {chartContent}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    );
  }

  return chartContent;
});

export default TradeCandlestickChart;
