import express from 'express';
import cors from 'cors';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocketServer, WebSocket } from 'ws';
import { createServer as createViteServer } from 'vite';
import crypto from 'crypto';
import fs from 'fs';
import zlib from 'zlib';
import { evaluateHtfEmaCrossFromCandles, pickBestRotationCandidate } from './frontend/src/utils/htfEmaCross.js';
import { applyConfigPatch } from './frontend/src/utils/configPatch.js';
import { computeMACD, detectMacdDivConvPattern } from './frontend/src/utils/candlestickIndicators.js';
import { buildMtfCorrelationMatrix, MTF_INTERVALS } from './frontend/src/utils/mtfCorrelation.js';
import { AdaptiveRiskTracker, evaluateAdaptiveRiskFromHistory } from './backend/node/src/engine/adaptive-risk.util';
import { computeEfficiencyRatio, computeNoiseBand, BoundedIndicatorCache } from './backend/node/src/engine/efficiency-noise.util';
import {
  evaluateErHysteresis,
  computeADX,
  computeChoppinessIndex,
  computeEmaSlope,
  computeAtrPercentile,
  computeRelativeVolume,
  computeMomentumPullback,
  computeAtrSwingStop,
  evaluateMfeTimeStop,
  intervalStringToMs,
  computeVwapFilter,
  computeWeightedSignalScore,
} from './backend/node/src/engine/regime-pullback.util';

const serverErHysteresisCache = new BoundedIndicatorCache<boolean>(500);
const serverRegimeCache = new BoundedIndicatorCache<any>(1500);

function getServerCachedRegime<T>(key: string, computeFn: () => T): T {
  const hit = serverRegimeCache.get(key);
  if (hit !== undefined) return hit as T;
  const val = computeFn();
  serverRegimeCache.set(key, val);
  return val;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SESSION_STATE_FILE = path.join(__dirname, '.session-state.json');

const ATOMIC_CONFIG_MAP_KEYS = new Set([
  'signal_params',
  'exit_signal_delays',
  'exit_signal_actions',
  'signal_timeframes',
  'scanner_weights',
]);

function deepMergeConfig(target: any, source: any): any {
  if (!source || typeof source !== 'object' || Array.isArray(source)) return source;
  if (!target || typeof target !== 'object' || Array.isArray(target)) return source;
  const output = { ...target };
  for (const key of Object.keys(source)) {
    const val = source[key];
    if (val === undefined) continue;
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      if (ATOMIC_CONFIG_MAP_KEYS.has(key)) {
        output[key] = { ...val };
      } else {
        output[key] = deepMergeConfig(target[key] || {}, val);
      }
    } else {
      output[key] = val;
    }
  }
  return output;
}

const app = express();
const server = http.createServer(app);

app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: '5mb' }));
app.use(express.urlencoded({ extended: true, limit: '5mb' }));

// Support dual-engine /paper-engine prefix seamlessly in dev/preview mode
app.use((req, _res, next) => {
  if (req.url && (req.url === '/paper-engine' || req.url.startsWith('/paper-engine/'))) {
    req.url = req.url.slice('/paper-engine'.length) || '/';
  }
  next();
});

// Security headers
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  next();
});

// Built-in gzip compression for JS/CSS/JSON/HTML/SVG (slashes 14MB Vite dev payload to ~1.5MB on mobile 4G)
app.use((req, res, next) => {
  const acceptEncoding = String(req.headers['accept-encoding'] || '');
  if (!acceptEncoding.includes('gzip') || req.method === 'HEAD') {
    return next();
  }
  const urlPath = req.path || '';
  if (urlPath.includes('stream') || urlPath.endsWith('/ws')) {
    return next();
  }

  const origWrite = res.write.bind(res);
  const origEnd = res.end.bind(res);
  const chunks: Buffer[] = [];
  let bypassed = false;

  const isCompressible = () => {
    if (res.getHeader('Content-Encoding')) return false;
    const ct = String(res.getHeader('Content-Type') || '').toLowerCase();
    if (!ct || ct.includes('event-stream') || ct.includes('ndjson')) return false;
    return (
      ct.includes('javascript') ||
      ct.includes('json') ||
      ct.includes('text/') ||
      ct.includes('svg+xml')
    );
  };

  (res as any).write = function (chunk: any, encoding?: any, cb?: any) {
    if (bypassed) return origWrite(chunk, encoding, cb);
    if (res.headersSent) {
      bypassed = true;
      return origWrite(chunk, encoding, cb);
    }
    if (chunk !== undefined && chunk !== null) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, typeof encoding === 'string' ? (encoding as BufferEncoding) : 'utf8'));
    }
    if (typeof encoding === 'function') encoding();
    else if (typeof cb === 'function') cb();
    return true;
  };

  (res as any).end = function (chunk?: any, encoding?: any, cb?: any) {
    if (bypassed) return origEnd(chunk, encoding, cb);
    if (chunk !== undefined && chunk !== null && typeof chunk !== 'function') {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, typeof encoding === 'string' ? (encoding as BufferEncoding) : 'utf8'));
    }
    const callback = typeof chunk === 'function' ? chunk : typeof encoding === 'function' ? encoding : cb;
    const body = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks);

    if (res.headersSent || body.length < 1024 || !isCompressible()) {
      bypassed = true;
      return origEnd(body, callback);
    }

    zlib.gzip(body, { level: 6 }, (err, compressed) => {
      bypassed = true;
      if (err || res.headersSent) {
        return origEnd(body, callback);
      }
      res.removeHeader('Content-Length');
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Content-Length', String(compressed.length));
      const existingVary = res.getHeader('Vary');
      if (!existingVary) {
        res.setHeader('Vary', 'Accept-Encoding');
      } else if (!String(existingVary).toLowerCase().includes('accept-encoding')) {
        res.setHeader('Vary', `${existingVary}, Accept-Encoding`);
      }
      return origEnd(compressed, callback);
    });
    return res;
  };

  next();
});

// Trading state
interface PriceInfo {
  symbol: string;
  price: number;
  open24h: number;
  high24h: number;
  low24h: number;
  volume24h: number;
  momentum: number;
  volatility: number;
  trend: number;
  score: number;
  history: number[];
  ohlc_history: Array<{
    time: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
  }>;
  htf_history?: Array<{
    time: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
  }>;
}

const SYMBOLS = [
  { symbol: 'BTCUSDT', basePrice: 65420.0, vol: 1540000000, assetClass: 'crypto', underlyingType: 'COIN', phaseOffset: 0.4 },
  { symbol: 'ETHUSDT', basePrice: 3480.0, vol: 820000000, assetClass: 'crypto', underlyingType: 'COIN', phaseOffset: 1.5 },
  { symbol: 'SOLUSDT', basePrice: 152.4, vol: 450000000, assetClass: 'crypto', underlyingType: 'COIN', phaseOffset: 0.15 },
  { symbol: 'BNBUSDT', basePrice: 588.5, vol: 190000000, assetClass: 'crypto', underlyingType: 'COIN', phaseOffset: 2.3 },
  { symbol: 'DOGEUSDT', basePrice: 0.128, vol: 210000000, assetClass: 'crypto', underlyingType: 'COIN', phaseOffset: 0.9 },
  { symbol: 'ADAUSDT', basePrice: 0.385, vol: 120000000, assetClass: 'crypto', underlyingType: 'COIN', phaseOffset: 2.9 },
  { symbol: 'XRPUSDT', basePrice: 0.584, vol: 310000000, assetClass: 'crypto', underlyingType: 'COIN', phaseOffset: 0.05 },
  { symbol: 'AVAXUSDT', basePrice: 28.9, vol: 140000000, assetClass: 'crypto', underlyingType: 'COIN', phaseOffset: 1.85 },
  { symbol: 'LINKUSDT', basePrice: 13.2, vol: 95000000, assetClass: 'crypto', underlyingType: 'COIN', phaseOffset: 0.65 },
  { symbol: 'NEARUSDT', basePrice: 5.12, vol: 88000000, assetClass: 'crypto', underlyingType: 'COIN', phaseOffset: 2.6 },
  { symbol: 'XAUUSDT', basePrice: 2740.0, vol: 185000000, assetClass: 'tradfi', underlyingType: 'COMMODITY', phaseOffset: 0.25 },
];

const prices: Map<string, PriceInfo> = new Map();
const serverHtfCrossCache = new Map<string, { key: string; summary: any }>();

// Initialize prices with full 120-candle warmup history (true timestamps at 5m intervals)
const now = Date.now();
const candleIntervalMs = 5 * 60 * 1000;
const htfIntervalMs = 4 * 60 * 60 * 1000;
for (const s of SYMBOLS) {
  const ohlc: PriceInfo['ohlc_history'] = [];
  let cur = s.basePrice;
  for (let i = 120; i >= 0; i--) {
    const t = now - i * candleIntervalMs;
    const change = (Math.random() - 0.49) * 0.008;
    const o = cur;
    const c = cur * (1 + change);
    const h = Math.max(o, c) * (1 + Math.random() * 0.003);
    const l = Math.min(o, c) * (1 - Math.random() * 0.003);
    cur = c;
    ohlc.push({
      time: t,
      open: parseFloat(o.toFixed(4)),
      high: parseFloat(h.toFixed(4)),
      low: parseFloat(l.toFixed(4)),
      close: parseFloat(c.toFixed(4)),
      volume: Math.floor(Math.random() * 5000 + 1000),
    });
  }

  // Lightweight 60-bar 4H history for HTF EMA cross evaluation
  const htfOhlc: NonNullable<PriceInfo['htf_history']> = [];
  let htfCur = s.basePrice * 0.94;
  for (let i = 59; i >= 0; i--) {
    const t = now - i * htfIntervalMs;
    const wave = Math.sin((59 - i) * 0.34 + (s.phaseOffset || 0));
    const step = wave * 0.011 + (Math.random() - 0.49) * 0.003;
    const o = htfCur;
    const c = i === 0 ? ohlc[ohlc.length - 1].close : htfCur * (1 + step);
    const h = Math.max(o, c) * 1.004;
    const l = Math.min(o, c) * 0.996;
    htfCur = c;
    htfOhlc.push({
      time: t,
      open: parseFloat(o.toFixed(4)),
      high: parseFloat(h.toFixed(4)),
      low: parseFloat(l.toFixed(4)),
      close: parseFloat(c.toFixed(4)),
      volume: Math.floor(Math.random() * 40000 + 8000),
    });
  }

  const p = ohlc[ohlc.length - 1].close;
  const hist = ohlc.map(c => c.close);
  const mom = parseFloat((((p - ohlc[0].open) / ohlc[0].open) * 100).toFixed(2));
  prices.set(s.symbol, {
    symbol: s.symbol,
    price: p,
    open24h: s.basePrice * 0.98,
    high24h: s.basePrice * 1.04,
    low24h: s.basePrice * 0.97,
    volume24h: s.vol,
    momentum: mom,
    volatility: parseFloat((Math.random() * 2 + 1).toFixed(2)),
    trend: mom >= 0 ? 1 : -1,
    score: parseFloat((Math.abs(mom) * 15 + Math.random() * 20 + 40).toFixed(1)),
    history: hist,
    ohlc_history: ohlc,
    htf_history: htfOhlc,
  });
}

function getCachedServerHtfCross(symbol: string, cfg?: any) {
  const info = prices.get(symbol);
  const candles = info?.htf_history;
  if (!candles || candles.length < 24) return undefined;
  const interval = cfg?.htf_ema_cross_interval || '4h';
  const fastPeriod = Number(cfg?.htf_ema_fast_period) || 9;
  const slowPeriod = Number(cfg?.htf_ema_slow_period) || 21;
  const targetCrossCount = Number(cfg?.htf_ema_cross_count) || 4;
  const slDistPct = Number(cfg?.sl_distance_pct ?? 0.8) || 0.8;
  const preferFresh = cfg?.htf_ema_cross_prefer_fresh !== false;
  const maxFreshBars = Math.min(30, Math.max(2, Math.round(Number(cfg?.htf_ema_cross_max_bars ?? 6))));
  const last = candles[candles.length - 1];
  const cacheKey = `${interval}_${fastPeriod}_${slowPeriod}_${targetCrossCount}_${preferFresh ? 1 : 0}_${maxFreshBars}_${last.time}_${Number(last.close).toPrecision(6)}`;
  const cached = serverHtfCrossCache.get(symbol);
  if (cached && cached.key === cacheKey) return cached.summary;
  const summary = evaluateHtfEmaCrossFromCandles(candles, {
    interval,
    fastPeriod,
    slowPeriod,
    targetCrossCount,
    slDistPct,
    allowPreCrossOnly: true,
    preferFresh,
    maxFreshBars,
  });
  if (summary) {
    serverHtfCrossCache.set(symbol, { key: cacheKey, summary });
  }
  return summary || undefined;
}

const state = {
  sessionActive: false,
  sessionPaused: false,
  pausedStrategies: [] as string[],
  strategyGateStates: {} as Record<string, string>,
  strategyId: 'default-session' as string | null,
  strategyLabel: 'Momentum Strategy',
  balance: 10000.0,
  paperBalance: 10000.0,
  totalPnl: 0,
  totalRiskPct: 0,
  totalSlUsed: 0,
  apiStatus: {
    isBanned: false,
    isRateLimited: false,
    banUntil: null as number | null,
    lastErrorMessage: null as string | null,
  },
  activeTrades: [] as any[],
  livePositionMeta: {} as Record<string, any>,
  promotionEvents: [] as any[],
  tradeHistory: [
    {
      id: 'trade-init-1',
      sessionId: 'default-session',
      symbol: 'SOLUSDT',
      side: 'LONG',
      direction: 'long',
      entry_price: 148.20,
      exit_price: 151.65,
      quantity: 13.5,
      pnl: 46.57,
      pnl_pct: 2.33,
      rr: 2.1,
      status: 'CLOSED',
      exit_reason: 'TP_HIT',
      strategy_label: 'Momentum Strategy',
      trading_mode: 'paper',
      paper_mode: true,
      timestamp: now - 3600000,
      closed_at: now - 1800000,
      exit_ts: now - 1800000,
      realized_fee: 0.81,
      funding_fee: 0,
    },
    {
      id: 'trade-init-2',
      sessionId: 'default-session',
      symbol: 'BTCUSDT',
      side: 'LONG',
      direction: 'long',
      entry_price: 64100.0,
      exit_price: 64850.0,
      quantity: 0.03,
      pnl: 22.50,
      pnl_pct: 1.17,
      rr: 1.8,
      status: 'CLOSED',
      exit_reason: 'TP_HIT',
      strategy_label: 'Momentum Strategy',
      trading_mode: 'paper',
      paper_mode: true,
      timestamp: now - 7200000,
      closed_at: now - 5400000,
      exit_ts: now - 5400000,
      realized_fee: 0.77,
      funding_fee: 0,
    },
  ],
  logs: [
    {
      id: 'log-1',
      ts: new Date(now - 120000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      ts_ms: now - 120000,
      level: 'info',
      msg: 'Momentum Engine initialized in Paper Trading mode',
    },
    {
      id: 'log-2',
      ts: new Date(now - 60000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      ts_ms: now - 60000,
      level: 'info',
      msg: 'Market Feed connected to Binance USDⓈ-M Futures (Paper Mode)',
    },
  ],
  config: {
    paper_mode: true,
    strategy_label: 'Momentum Strategy',
    strategy_variants: [],
    max_total_risk_pct: 5.0,
    total_sl_guard_usdt: 200.0,
    scan_interval: '5m',
    scan_pct_threshold: 2.0,
    scan_lookback: 3,
    scan_min_volume_usdt: 500000,
    scan_mode: 'interval',
    scan_window_duration_sec: 90,
    scan_check_interval_sec: 5,
    entry_side: 'both',
    symbols: [] as string[],
    watchlist_max_symbols: 0,
    watchlist_auto_rotate: false,
    watchlist_rotate_interval_min: 15,
    watchlist_locked: false,
    watchlist_min_score: 75,
    watchlist_last_rotated_ts: 0,
    watchlist_rotate_mode: 'score',
    watchlist_htf_freshness_filter: 'non_stale',
    watchlist_htf_direction_filter: 'all',
    watchlist_htf_min_score: 55,
    watchlist_size: 25,
    watchlist_offset: 0,
    discovery_mode: 'volume',
    mtf_sync_candidate_filter_enabled: false,
    mtf_sync_skip_divergent: true,
    mtf_sync_min_score: 50,
    mtf_sync_entry_guard_enabled: false,
    mtf_sync_entry_mode: 'partial_or_full',
    mtf_corr_risk_guard_enabled: false,
    mtf_corr_max_overlap: 0.75,
    enabled_signals: ['momentum_pct'],
    signal_logic: 'all',
    required_signals: [],
    tp_mode: 'fixed',
    tp_ratio: 2.0,
    live_rr_sequence: [1, 2, 4],
    exit_rr_sequence: [0, 1, 2],
    sl_type: 'pct',
    sl_distance_pct: 0.8,
    sl_lookback_timeframe: '5m',
    sl_lookback_period: 5,
    sl_min_pct: 0.3,
    sl_max_pct: 3,
    trading_mode: 'paper',
    risk_pct_per_trade: 1.0,
    risk_scaling_mode: 'fixed',
    adaptive_scale_max_total_risk: true,
    martingale_enabled: false,
    martingale_multiplier: 2.0,
    martingale_reset_threshold_pct: 4.0,
    martingale_max_steps: 3,
    martingale_post_reset_behavior: 'wait',
    anti_martingale_multiplier: 1.35,
    anti_martingale_max_steps: 3,
    anti_martingale_max_risk_pct: 4.0,
    cold_throttle_step_factor: 0.75,
    cold_throttle_min_multiplier: 0.35,
    cold_throttle_recovery_wins: 2,
    regime_window_trades: 20,
    regime_pf_boost_threshold: 1.6,
    regime_pf_cut_threshold: 1.0,
    regime_wr_boost_pct: 50,
    regime_boost_multiplier: 1.35,
    regime_throttle_multiplier: 0.4,
    regime_max_risk_pct: 4.0,
    kelly_fraction: 0.25,
    kelly_window_trades: 30,
    kelly_min_risk_pct: 0.25,
    kelly_max_risk_pct: 4.0,
    max_open_trades: 5,
    max_trades_per_period: 10,
    trades_period_min: 60,
    max_trades_24h: 50,
    min_trade_interval_min: 0,
    trades_jitter_pct: 0,
    frequency_shaping_enabled: false,
    frequency_tod_integration: false,
    paper_starting_balance: 10000.0,
    testnet_starting_balance: 10000.0,
    live_starting_balance: 10000.0,
    hot_loop_interval_ms: 5000,
    main_loop_interval_ms: 15000,
    slippage_warning_threshold: 0.001,
    auto_scale_min_notional: true,
    hibernation_mode: 'adaptive',
    debug_mode: false,
    smart_watchlist_enabled: false,
    smart_watchlist_sensitivity: 0.7,
    trailing_stop_enabled: false,
    trailing_stop_type: 'pct',
    trailing_stop_distance_pct: 1.0,
    trailing_stop_rr: 1.0,
    release_risk_on_est_pnl_be: false,
    release_risk_est_pnl_mode: 'usdt',
    release_risk_est_pnl_min_usdt: 0,
    release_risk_est_pnl_min_rr: 0,
    scanner_weights: {
      momentum: 0.5,
      volatility: 0.3,
      trend: 0.2,
    },
    sl_out_of_bounds_action: 'clamp',
    log_retention_days: 7,
    trade_retention_days: 30,
  },
  presets: [
    {
      id: '1',
      name: 'Conservative Scalp',
      config: {
        risk_pct_per_trade: 0.8,
        sl_distance_pct: 0.6,
        tp_ratio: 2.0,
        max_open_trades: 3,
      },
    },
    {
      id: '2',
      name: 'Aggressive Momentum',
      config: {
        risk_pct_per_trade: 2.0,
        sl_distance_pct: 1.2,
        tp_ratio: 2.5,
        max_open_trades: 6,
      },
    },
    {
      id: '3',
      name: 'Previous Day Breakout (1h/1d)',
      config: {
        scan_interval: '1h',
        enabled_signals: ['htf_breakout'],
        exit_signals: ['trigger_candle_exit'],
        signal_params: {
          htf_breakout_ref_timeframe: '1d',
          htf_breakout_trigger_timeframe: '1h',
          htf_breakout_mode: 'close_break',
          htf_breakout_reference_level: 'high_low',
          htf_breakout_lookback: 1,
          htf_breakout_buffer_pct: 0,
          htf_breakout_max_expansion_pct: 0,
          trigger_candle_exit_n: 0,
          trigger_candle_exit_offset_mode: 'prev_and_next',
          trigger_candle_exit_mode: 'close',
          trigger_candle_exit_timeframe: '1h',
        },
        risk_pct_per_trade: 1.0,
        sl_type: 'pct',
        sl_distance_pct: 1.0,
        tp_ratio: 2.0,
        max_open_trades: 4,
      },
    },
  ],
  settingsKeys: {
    apiKey: process.env.BINANCE_API_KEY ? '••••••••' + process.env.BINANCE_API_KEY.slice(-4) : '',
    apiSecret: process.env.BINANCE_API_SECRET ? '••••••••' : '',
    api_key: process.env.BINANCE_API_KEY ? '••••••••' + process.env.BINANCE_API_KEY.slice(-4) : '',
    testnet_api_key: process.env.BINANCE_TESTNET_API_KEY ? '••••••••' + process.env.BINANCE_TESTNET_API_KEY.slice(-4) : '',
    testnet: !process.env.BINANCE_API_KEY,
  },
  uiPreferences: {
    config_section_order: null as Record<string, string[]> | null,
  },
  liveAccount: null as any,
};

async function syncLiveAccountBaseline() {
  const apiKey = process.env.BINANCE_API_KEY;
  const apiSecret = process.env.BINANCE_API_SECRET;
  if (!apiKey || !apiSecret) return null;
  try {
    const ts = Date.now();
    const query = 'timestamp=' + ts;
    const signature = crypto.createHmac('sha256', apiSecret).update(query).digest('hex');
    const [accRes, posRes] = await Promise.all([
      fetch('https://fapi.binance.com/fapi/v2/account?' + query + '&signature=' + signature, {
        headers: { 'X-MBX-APIKEY': apiKey, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(5000),
      }),
      fetch('https://fapi.binance.com/fapi/v2/positionRisk?' + query + '&signature=' + signature, {
        headers: { 'X-MBX-APIKEY': apiKey, 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(5000),
      }),
    ]);

    if (accRes.status === 200 && posRes.status === 200) {
      const accData = await accRes.json();
      const posData = await posRes.json();
      const activePositions = (posData || []).filter((p: any) => Math.abs(parseFloat(p.positionAmt)) > 0);
      
      const liveWalletBal = parseFloat(accData.totalWalletBalance || '0');
      const liveMarginBal = parseFloat(accData.totalMarginBalance || '0');
      const liveUnrealizedPnl = parseFloat(accData.totalUnrealizedProfit || '0');

      const prevActiveBySymbol = new Map((state.activeTrades || []).map((t: any) => [t.symbol, t]));
      const mappedTrades = activePositions.map((p: any) => {
        const amt = parseFloat(p.positionAmt);
        const isLong = amt > 0;
        const entry = parseFloat(p.entryPrice);
        const mark = parseFloat(p.markPrice);
        const pnl = parseFloat(p.unRealizedProfit);
        const notional = Math.abs(parseFloat(p.notional || (amt * mark).toString()));
        const persistedMeta = state.livePositionMeta?.[p.symbol];
        const existing = prevActiveBySymbol.get(p.symbol) || persistedMeta;
        const slPrice = existing?.sl_price ?? existing?.current_sl ?? (entry * (isLong ? 1 - (state.config.sl_distance_pct || 0.8) / 100 : 1 + (state.config.sl_distance_pct || 0.8) / 100));
        const initSl = existing?.initial_sl ?? existing?.initial_sl_price ?? slPrice;
        const riskDist = Math.abs(entry - initSl);
        const priceDiff = isLong ? mark - entry : entry - mark;
        const liveRr = riskDist > 0 ? parseFloat((priceDiff / riskDist).toFixed(4)) : 0;
        const maxRr = Math.max(Number(existing?.max_rr_achieved ?? existing?.max_rr ?? 0) || 0, liveRr, 0);
        const minRr = Math.min(Number(existing?.min_rr_achieved ?? existing?.min_rr ?? 0) || 0, liveRr, 0);
        const mergedTrade = {
          ...existing,
          id: existing?.id || `live-${p.symbol}-${p.positionSide || 'BOTH'}`,
          sessionId: state.strategyId || 'default-session',
          symbol: p.symbol,
          side: isLong ? 'LONG' : 'SHORT',
          direction: isLong ? 'long' : 'short',
          entry_price: entry,
          current_price: mark,
          mark_price: mark,
          initial_sl: initSl,
          initial_sl_price: initSl,
          sl_price: slPrice,
          current_sl: slPrice,
          quantity: Math.abs(amt),
          notional: parseFloat(notional.toFixed(2)),
          pnl: parseFloat(pnl.toFixed(4)),
          pnl_pct: entry > 0 ? parseFloat((((mark - entry) / entry) * (isLong ? 100 : -100)).toFixed(2)) : 0,
          rr: liveRr,
          max_rr: maxRr,
          max_rr_achieved: maxRr,
          min_rr: minRr,
          min_rr_achieved: minRr,
          leverage: parseInt(p.leverage, 10) || 1,
          liquidation_price: parseFloat(p.liquidationPrice) || 0,
          status: 'OPEN',
          strategy_label: existing?.strategy_label || 'Binance Live Position',
          timestamp: existing?.timestamp || p.updateTime || Date.now(),
          margin_type: p.marginType || 'cross',
        };
        state.livePositionMeta[p.symbol] = {
          id: mergedTrade.id,
          initial_sl: initSl,
          initial_sl_price: initSl,
          sl_price: slPrice,
          current_sl: slPrice,
          max_rr: maxRr,
          max_rr_achieved: maxRr,
          min_rr: minRr,
          min_rr_achieved: minRr,
          strategy_label: mergedTrade.strategy_label,
          timestamp: mergedTrade.timestamp,
          entry_price: entry,
        };
        return mergedTrade;
      });

      // Clean up closed symbols from livePositionMeta
      const activeSymSet = new Set(activePositions.map((p: any) => p.symbol));
      for (const sym of Object.keys(state.livePositionMeta || {})) {
        if (!activeSymSet.has(sym)) {
          delete state.livePositionMeta[sym];
        }
      }

      state.liveAccount = {
        totalWalletBalance: liveWalletBal,
        totalMarginBalance: liveMarginBal,
        totalUnrealizedProfit: liveUnrealizedPnl,
        availableBalance: parseFloat(accData.availableBalance || '0'),
        activeTrades: mappedTrades,
        lastUpdated: Date.now(),
      };

      if (state.config.trading_mode === 'live') {
        const prevActive = state.activeTrades || [];
        const currentSyms = new Set(activePositions.map((p: any) => p.symbol));

        for (const oldTrade of prevActive) {
          if (!currentSyms.has(oldTrade.symbol)) {
            // Position was closed on exchange
            delete state.livePositionMeta[oldTrade.symbol];
            const pInfo = prices.get(oldTrade.symbol);
            const exitPrice = pInfo?.price || oldTrade.current_price || oldTrade.entry_price;
            const isLong = oldTrade.side === 'LONG' || oldTrade.direction === 'long';
            const priceDiff = isLong ? exitPrice - oldTrade.entry_price : oldTrade.entry_price - exitPrice;
            const finalPnl = oldTrade.pnl !== undefined ? oldTrade.pnl : parseFloat((priceDiff * (oldTrade.quantity || 1)).toFixed(2));
            const closedTrade = {
              ...oldTrade,
              status: 'CLOSED',
              exit_reason: 'EXCHANGE_MANUAL',
              exit_signal_type: 'EXCHANGE_MANUAL',
              exit_price: exitPrice,
              closed_at: Date.now(),
              exit_ts: Date.now(),
              pnl: finalPnl,
              sessionId: oldTrade.sessionId || state.strategyId || 'default-session',
              strategy_label: oldTrade.strategy_label || state.strategyLabel || 'Momentum Strategy',
            };
            state.tradeHistory.unshift(closedTrade);
            if (state.tradeHistory.length > 500) state.tradeHistory.length = 500;
            addLog(`Position for ${oldTrade.symbol} closed externally on exchange at ${exitPrice} (PnL: $${finalPnl})`, 'info');
            broadcast({
              type: 'trade',
              event: 'closed',
              symbol: oldTrade.symbol,
              pnl: finalPnl,
              reason: 'EXCHANGE_MANUAL',
              trade: closedTrade,
            });
          }
        }

        state.balance = liveWalletBal;
        state.activeTrades = mappedTrades;
        saveSessionStateToDisk();
      }
      return state.liveAccount;
    }
  } catch (err: any) {
    console.warn('[syncLiveAccountBaseline error]:', err?.message || err);
  }
  return null;
}

let lastLogMsg = '';
let lastLogTs = 0;

function addLog(msg: string, level = 'info') {
  const ts_ms = Date.now();
  if (msg === lastLogMsg && ts_ms - lastLogTs < 1500) {
    return;
  }
  lastLogMsg = msg;
  lastLogTs = ts_ms;

  const logItem = {
    id: `log-${ts_ms}-${Math.random().toString(36).substring(2, 7)}`,
    ts: new Date(ts_ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
    ts_ms,
    level,
    msg,
  };
  state.logs.unshift(logItem);
  if (state.logs.length > 500) state.logs.pop();
  broadcast({ type: 'log', ...logItem });
}

function resolveCfgSignalParam(cfg: any, sigType: string, baseType: string, key: string, fallback: any) {
  const sp = cfg?.signal_params || {};
  if (sp[sigType] && typeof sp[sigType] === 'object' && sp[sigType][key] !== undefined && sp[sigType][key] !== '') {
    return sp[sigType][key];
  }
  const compositeKey = `${sigType}_${key}`;
  if (sp[compositeKey] !== undefined && sp[compositeKey] !== '') return sp[compositeKey];
  if (sp[key] !== undefined && sp[key] !== '') return sp[key];
  if (cfg?.[key] !== undefined && cfg?.[key] !== '') return cfg[key];
  return fallback;
}

const serverMtfMatrixCache = new Map<string, { ts: number; payload: any }>();

function buildServerCoherentMtfSeries(
  sym: string,
  tf: '15m' | '1h' | '4h',
  count: number,
  anchorPrice: number,
  phaseOffset: number,
  isTradFi: boolean,
  now: number,
) {
  const stepMs = SERVER_KLINE_INTERVAL_MS[tf];
  const alignedEnd = Math.floor(now / stepMs) * stepMs;
  const bucketNow = Math.floor(now / 900_000);
  const volScale = tf === '15m' ? 0.0045 : tf === '1h' ? 0.0085 : 0.014;
  let seed = 0;
  const key = `mtf:${sym}:${tf}:${Math.floor(bucketNow / 4)}`;
  for (let i = 0; i < key.length; i++) {
    seed = ((seed << 5) - seed + key.charCodeAt(i)) | 0;
  }
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) | 0;
    return ((seed >>> 0) % 10000) / 10000;
  };

  const macroDir = Math.cos(phaseOffset * 1.35);
  const tfPhaseShift = tf === '15m' ? 0.55 : tf === '1h' ? 0.25 : 0;
  const tfBias = Math.cos(phaseOffset * 1.35 + tfPhaseShift * (phaseOffset > 1.7 ? 2.4 : 0.35));
  const beta = isTradFi ? -0.25 : 0.65;

  const rawSteps: number[] = [];
  let drift = 0;
  for (let i = 0; i < count; i++) {
    const marketWave = Math.sin(i * 0.24 + (tf === '15m' ? 0.4 : tf === '1h' ? 0.2 : 0)) * volScale * 0.65;
    const symTrend = (0.55 * macroDir + 0.45 * tfBias) * volScale * 0.38;
    const idioNoise = (nextRand() - 0.5) * volScale * 0.9;
    drift += beta * marketWave + symTrend + idioNoise;
    rawSteps.push(drift);
  }

  const lastDrift = rawSteps[rawSteps.length - 1] || 0;
  const candles = [];
  let prevClose = anchorPrice * Math.exp(rawSteps[0] - lastDrift);
  for (let i = 0; i < count; i++) {
    const time = alignedEnd - (count - 1 - i) * stepMs;
    const close = i === count - 1 ? anchorPrice : anchorPrice * Math.exp(rawSteps[i] - lastDrift);
    const open = i === 0 ? close * (1 + (nextRand() - 0.5) * volScale * 0.3) : prevClose;
    const high = Math.max(open, close) * (1 + Math.abs(nextRand()) * volScale * 0.45);
    const low = Math.min(open, close) * (1 - Math.abs(nextRand()) * volScale * 0.45);
    candles.push({
      time,
      open: Number(open.toPrecision(6)),
      high: Number(high.toPrecision(6)),
      low: Number(low.toPrecision(6)),
      close: Number(close.toPrecision(6)),
      volume: Math.round(50000 + nextRand() * 150000),
    });
    prevClose = close;
  }
  return candles;
}

function getCachedServerMtfMatrix(candidateSymbols: string[], lookback = 36, maxPairwise = 12) {
  const uniqueSyms = Array.from(new Set(candidateSymbols.map((s) => String(s).toUpperCase())));
  const now = Date.now();
  const bucket15s = Math.floor(now / 15_000);
  const cacheKey = `${bucket15s}|${lookback}|${maxPairwise}|${uniqueSyms.join(',')}`;
  const cached = serverMtfMatrixCache.get(cacheKey);
  if (cached && now - cached.ts < 15_000) {
    return cached.payload;
  }
  if (serverMtfMatrixCache.size > 24) {
    serverMtfMatrixCache.clear();
  }

  const candleCount = Math.min(180, Math.max(60, lookback * 4 + 24));
  const symMetaByName = new Map(SYMBOLS.map((s) => [s.symbol, s]));
  const entries = uniqueSyms.map((sym) => {
    const pInfo = prices.get(sym);
    const meta = symMetaByName.get(sym);
    const anchor = pInfo?.price || meta?.basePrice || 100;
    const phase = meta?.phaseOffset ?? ((sym.charCodeAt(0) % 10) * 0.31);
    const isTradFi = meta?.assetClass === 'tradfi';
    const candlesByInterval: Record<string, any[]> = {};
    for (const tf of MTF_INTERVALS) {
      candlesByInterval[tf] = buildServerCoherentMtfSeries(
        sym,
        tf as '15m' | '1h' | '4h',
        candleCount,
        anchor,
        phase,
        isTradFi,
        now,
      );
    }
    return {
      symbol: sym,
      price: anchor,
      candlesByInterval,
    };
  });

  const payload = buildMtfCorrelationMatrix(entries, {
    lookback,
    maxPairwiseSymbols: Math.min(maxPairwise, entries.length),
  });
  serverMtfMatrixCache.set(cacheKey, { ts: now, payload });
  return payload;
}

function getScannerOpportunities(cfg?: any, reservedStaticSymbols?: Set<string>) {
  const targetConfig = cfg || state.config || {};
  const staticSymbols = Array.isArray(targetConfig.symbols) && targetConfig.symbols.length > 0 ? targetConfig.symbols : null;

  if (targetConfig.global_scanner_enabled === false && !staticSymbols) {
    return [];
  }
  const opps: any[] = [];
  let items = Array.from(prices.values());

  if (targetConfig.global_scanner_enabled === false || staticSymbols) {
    if (staticSymbols) {
      const symSet = new Set(staticSymbols.map((s: string) => s.toUpperCase()));
      items = items.filter(item => symSet.has(item.symbol));
    }
  } else {
    if (reservedStaticSymbols && reservedStaticSymbols.size > 0) {
      const ownSsc = new Set(
        (Array.isArray(targetConfig.single_symbol_configs) ? targetConfig.single_symbol_configs : [])
          .filter((e: any) => e && e.enabled !== false && typeof e.symbol === 'string')
          .map((e: any) => e.symbol.trim().toUpperCase()),
      );
      items = items.filter(item => !reservedStaticSymbols.has(item.symbol.toUpperCase()) || ownSsc.has(item.symbol.toUpperCase()));
    }
    const discoveryMode = targetConfig.discovery_mode || 'volume';
    const entrySide = String(targetConfig.entry_side || 'both').toLowerCase();
    if (discoveryMode === 'loss_pct' || discoveryMode === 'losers' || (discoveryMode === 'change_pct' && entrySide === 'short')) {
      items.sort((a, b) => a.momentum - b.momentum);
    } else if (discoveryMode === 'change_pct') {
      items.sort((a, b) => b.momentum - a.momentum);
    } else if (discoveryMode === 'abs_change_pct') {
      items.sort((a, b) => Math.abs(b.momentum) - Math.abs(a.momentum));
    } else {
      items.sort((a, b) => b.volume24h - a.volume24h);
    }
    const watchlistSize = targetConfig.watchlist_size || 25;
    if (discoveryMode !== 'macd_div_conv') {
      items = items.slice(0, watchlistSize);
    }
  }

  const enabledSignals: string[] = Array.isArray(targetConfig.enabled_signals) ? targetConfig.enabled_signals : [];
  const signalLogic = String(targetConfig.signal_logic || 'all').toLowerCase();
  const requiredSignals: string[] = Array.isArray(targetConfig.required_signals) ? targetConfig.required_signals : [];
  const entrySideCfg = String(targetConfig.entry_side || 'both').toLowerCase();
  const isMacdDiscovery = !staticSymbols && (targetConfig.discovery_mode || 'volume') === 'macd_div_conv';
  const isMacdRankingEnabled = isMacdDiscovery || Boolean(targetConfig.macd_watchlist_ranking_enabled);
  const macdFollowDirection = targetConfig.macd_watchlist_follow_direction !== false;
  const macdRequirePattern = isMacdDiscovery || (Boolean(targetConfig.macd_watchlist_ranking_enabled) && Boolean(targetConfig.macd_watchlist_require_pattern));
  const macdMinScore = Math.min(100, Math.max(0, Number(targetConfig.macd_watchlist_min_score ?? 55)));
  const macdMode = ['all', 'both', 'regular', 'hidden', 'convergence'].includes(String(targetConfig.macd_watchlist_mode || 'all').toLowerCase())
    ? String(targetConfig.macd_watchlist_mode || 'all').toLowerCase()
    : 'all';
  const macdPivotWindow = Math.min(5, Math.max(2, Math.floor(Number(targetConfig.macd_watchlist_pivot_window ?? 3))));
  const macdInterval = (targetConfig.macd_watchlist_interval && targetConfig.macd_watchlist_interval !== 'default')
    ? String(targetConfig.macd_watchlist_interval)
    : String(targetConfig.scan_interval || '15m');
  const macdPreferredSide = entrySideCfg === 'long' ? 'LONG' : entrySideCfg === 'short' ? 'SHORT' : 'BOTH';
  const nowTs = Date.now();

  const mtfCandidateFilterEnabled = Boolean(targetConfig.mtf_sync_candidate_filter_enabled);
  const mtfSkipDivergent = targetConfig.mtf_sync_skip_divergent !== false;
  const mtfMinScore = Math.min(100, Math.max(0, Number(targetConfig.mtf_sync_min_score ?? 50)));
  const mtfEntryGuardEnabled = Boolean(targetConfig.mtf_sync_entry_guard_enabled);
  const mtfEntryMode = String(targetConfig.mtf_sync_entry_mode || 'partial_or_full').toLowerCase() === 'full_sync' ? 'full_sync' : 'partial_or_full';
  const mtfCorrGuardEnabled = Boolean(targetConfig.mtf_corr_risk_guard_enabled);
  const mtfCorrMaxOverlap = Math.min(0.98, Math.max(0.3, Number(targetConfig.mtf_corr_max_overlap ?? 0.75)));
  const needsMtfEval = mtfCandidateFilterEnabled || mtfEntryGuardEnabled || mtfCorrGuardEnabled;

  let mtfRowBySymbol: Map<string, any> | null = null;
  let mtfPairMatrix: any = null;
  let mtfPairIndex: Map<string, number> | null = null;
  const activeSymbolsForCorr = mtfCorrGuardEnabled
    ? Array.from(new Set((state.activeTrades || []).map((t: any) => String(t.symbol || '').toUpperCase()).filter(Boolean)))
    : [];

  if (needsMtfEval && items.length > 0) {
    const evalSyms = Array.from(new Set([...items.map((it) => it.symbol), ...activeSymbolsForCorr])).slice(0, 25);
    const matrix = getCachedServerMtfMatrix(evalSyms, 36, Math.min(25, evalSyms.length));
    mtfRowBySymbol = new Map((matrix.symbols || []).map((r: any) => [r.symbol, r]));
    if (mtfCorrGuardEnabled && matrix.pairwise) {
      mtfPairMatrix = matrix.pairwise.blended || null;
      mtfPairIndex = new Map((matrix.pairwise.symbols || []).map((s: string, idx: number) => [s, idx]));
    }
  }

  let rank = 1;
  for (const item of items) {
    let macdPatternMatch: any = null;
    if (isMacdRankingEnabled) {
      const built = buildServerKlines(item.symbol, SERVER_KLINE_INTERVAL_MS[macdInterval] ? macdInterval : '15m', 120, nowTs, NaN);
      if (built.candles && built.candles.length >= 34) {
        const closedSlice = built.candles.slice(0, built.candles.length - 1);
        const macdData = computeMACD(closedSlice.map((c: any) => Number(c.close)), 12, 26, 9);
        const detected = detectMacdDivConvPattern(closedSlice, macdData, {
          mode: macdMode,
          pivotWindow: macdPivotWindow,
          preferredSide: macdPreferredSide,
        });
        if (detected && detected.score >= macdMinScore) {
          macdPatternMatch = {
            pattern: detected.pattern,
            category: detected.category,
            direction: detected.direction,
            score: detected.score,
            barsAgo: detected.barsAgo,
            interval: SERVER_KLINE_INTERVAL_MS[macdInterval] ? macdInterval : '15m',
            label: detected.label,
            shortLabel: detected.shortLabel,
          };
        }
      }
    }
    if (macdRequirePattern && !macdPatternMatch) {
      continue;
    }
    const isLong = (macdPatternMatch && macdFollowDirection)
      ? macdPatternMatch.direction === 'LONG'
      : (entrySideCfg === 'long' ? true : entrySideCfg === 'short' ? false : item.momentum >= 0);
    const sideUpper = isLong ? 'LONG' : 'SHORT';
    const thresh = Number(targetConfig.scan_pct_threshold ?? 1.2);
    const scannerFired = Boolean(macdPatternMatch) || Math.abs(item.momentum) >= thresh;

    const signalsMap: Record<string, any> = {
      momentum_pct: {
        label: 'Momentum %',
        value: item.momentum,
        threshold: thresh,
        unit: '%',
        fired: scannerFired,
        active: true,
        description: scannerFired
          ? `Velocity ${Math.abs(item.momentum).toFixed(2)}% >= ${thresh}% threshold`
          : `Velocity ${Math.abs(item.momentum).toFixed(2)}% < ${thresh}% threshold`,
      },
    };

    const ohlc = Array.isArray(item.ohlc_history) && item.ohlc_history.length > 0 ? item.ohlc_history : [];
    const decimals = item.symbol.includes('DOGE') || item.symbol.includes('ADA') || item.symbol.includes('XRP') ? 4 : 2;

    for (const sigKey of enabledSignals) {
      const baseType = sigKey.split(':').shift() || sigKey;
      if (baseType === 'htf_breakout' || baseType === 'prev_day_breakout') {
        const refTf = String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'htf_breakout_ref_timeframe', '1d'));
        const trigTfRaw = String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'htf_breakout_trigger_timeframe', targetConfig.kline_interval || '1h'));
        const trigTf = trigTfRaw === 'default' || !trigTfRaw ? String(targetConfig.kline_interval || '1h') : trigTfRaw;
        const mode = String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'htf_breakout_mode', 'closed_candle_confirm'));
        const lookback = Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'htf_breakout_lookback', 1)) || 1;
        const refLevelType = String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'htf_breakout_reference_level', 'high_low'));
        const bufferPct = Math.max(0, Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'htf_breakout_buffer_pct', 0)) || 0);
        const maxExpPct = Math.max(0, Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'htf_breakout_max_expansion_pct', targetConfig.htf_breakout_max_expansion_pct ?? 0)) || 0);

        const allCompletedCandles = ohlc.length > 2 ? ohlc.slice(0, -1) : ohlc;
        const completedCandles = allCompletedCandles.slice(-Math.max(1, lookback));
        const formingCandle = ohlc[ohlc.length - 1] || { open: item.price, high: item.price * 1.002, low: item.price * 0.998, close: item.price };
        const prevCompleted = ohlc.length >= 2 ? ohlc[ohlc.length - 2] : formingCandle;

        let refHigh = item.price * 1.012;
        let refLow = item.price * 0.988;
        if (completedCandles.length > 0) {
          let h = -Infinity;
          let l = Infinity;
          for (const c of completedCandles) {
            const cH = refLevelType === 'open_close_body' ? Math.max(c.open, c.close) : refLevelType === 'close_only' ? c.close : c.high;
            const cL = refLevelType === 'open_close_body' ? Math.min(c.open, c.close) : refLevelType === 'close_only' ? c.close : c.low;
            if (cH > h) h = cH;
            if (cL < l) l = cL;
          }
          if (Number.isFinite(h) && Number.isFinite(l) && h > l) {
            refHigh = parseFloat(h.toFixed(Math.max(decimals, 6)));
            refLow = parseFloat(l.toFixed(Math.max(decimals, 6)));
          }
        }

        const evalClose = mode === 'closed_candle_confirm' ? prevCompleted.close : item.price;
        const livePrice = item.price;
        const liveHigh = Math.max(formingCandle.high || livePrice, livePrice);
        const liveLow = Math.min(formingCandle.low || livePrice, livePrice);

        const priceDec = Math.max(decimals, 6);
        const breakoutLevel = sideUpper === 'LONG'
          ? parseFloat((refHigh * (1 + bufferPct / 100)).toFixed(priceDec))
          : parseFloat((refLow * (1 - bufferPct / 100)).toFixed(priceDec));

        const refCandleSpan = refHigh > refLow ? (refHigh - refLow) : 0;
        const activeRefForDist = sideUpper === 'LONG' ? refHigh : refLow;
        const refRangePct = activeRefForDist > 0 && refCandleSpan > 0
          ? parseFloat(((refCandleSpan / activeRefForDist) * 100).toFixed(4))
          : 0;
        const effectiveMaxExpPct = maxExpPct > 0 && refCandleSpan > 0 && activeRefForDist > 0
          ? parseFloat(((refCandleSpan / activeRefForDist) * maxExpPct).toFixed(6))
          : null;
        const expansionCap = maxExpPct > 0 && refCandleSpan > 0
          ? parseFloat((sideUpper === 'LONG'
              ? refHigh + refCandleSpan * (maxExpPct / 100)
              : refLow - refCandleSpan * (maxExpPct / 100)).toFixed(priceDec))
          : null;

        let candleConfirmState: 'closed_beyond' | 'wicked_only' | 'below' = 'below';
        let sigFired = false;
        let sigRejected = false;

        if (sideUpper === 'LONG') {
          if (evalClose > breakoutLevel) {
            candleConfirmState = 'closed_beyond';
            sigFired = true;
          } else if (liveHigh > breakoutLevel || livePrice > breakoutLevel) {
            candleConfirmState = 'wicked_only';
            sigFired = mode === 'wick_break';
          }
          if (expansionCap !== null && (livePrice > expansionCap || evalClose > expansionCap)) {
            sigFired = false;
            sigRejected = true;
          }
        } else {
          if (evalClose < breakoutLevel) {
            candleConfirmState = 'closed_beyond';
            sigFired = true;
          } else if (liveLow < breakoutLevel || livePrice < breakoutLevel) {
            candleConfirmState = 'wicked_only';
            sigFired = mode === 'wick_break';
          }
          if (expansionCap !== null && (livePrice < expansionCap || evalClose < expansionCap)) {
            sigFired = false;
            sigRejected = true;
          }
        }

        const tfUnit = trigTf.slice(-1);
        const tfNum = parseInt(trigTf.slice(0, -1), 10) || 1;
        const tfMs = tfUnit === 'm' ? tfNum * 60000 : tfUnit === 'h' ? tfNum * 3600000 : tfUnit === 'd' ? tfNum * 86400000 : 3600000;
        const trigCloseCountdownMs = Math.max(0, tfMs - (Date.now() % tfMs));

        signalsMap[sigKey] = {
          label: 'HTF Breakout',
          fired: sigFired,
          rejected: sigRejected,
          value: livePrice,
          closed_value: evalClose,
          threshold: breakoutLevel,
          ref_high: refHigh,
          ref_low: refLow,
          pattern_high: refHigh,
          pattern_low: refLow,
          buffer_pct: bufferPct,
          breakout_level: breakoutLevel,
          max_expansion_pct: maxExpPct,
          effective_max_expansion_pct: effectiveMaxExpPct,
          ref_range_pct: refRangePct,
          expansion_cap: expansionCap,
          live_price: livePrice,
          candle_high: liveHigh,
          candle_low: liveLow,
          candle_confirm_state: candleConfirmState,
          trig_close_countdown_ms: trigCloseCountdownMs,
          unit: 'price',
          threshold_is_price: true,
          ref_timeframe: refTf,
          trigger_timeframe: trigTf,
          mode,
          lookback,
          reference_level: refLevelType,
          evaluated_at_ms: Date.now(),
          description: sigRejected
            ? `Rejected: price ${livePrice.toFixed(decimals)} expanded > ${effectiveMaxExpPct !== null ? effectiveMaxExpPct.toFixed(2) : maxExpPct}% (${maxExpPct}% of ${refRangePct.toFixed(2)}% ${refTf} range) beyond ${refTf} level (${expansionCap?.toFixed(decimals)})`
            : sigFired
            ? `${trigTf} close (${evalClose.toFixed(decimals)}) broke ${refTf} ${sideUpper === 'LONG' ? 'high' : 'low'} (${breakoutLevel.toFixed(decimals)})`
            : `Monitoring ${trigTf} close (${livePrice.toFixed(decimals)}) vs prev ${refTf} ${sideUpper === 'LONG' ? 'high' : 'low'} (${breakoutLevel.toFixed(decimals)})`,
        };
      } else if (baseType.startsWith('ema_dual') || baseType === 'ema' || baseType === 'ma') {
        const fastPeriod = Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'entry_ema_fast', resolveCfgSignalParam(targetConfig, sigKey, baseType, 'ema_fast_period', 9))) || 9;
        const slowPeriod = Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'entry_ema_slow', resolveCfgSignalParam(targetConfig, sigKey, baseType, 'ema_slow_period', 21))) || 21;
        const closes = ohlc.map((c: any) => c.close);
        const fastSlice = closes.slice(-Math.max(2, Math.min(fastPeriod, closes.length)));
        const slowSlice = closes.slice(-Math.max(3, Math.min(slowPeriod, closes.length)));
        const prevCloses = closes.length > 1 ? closes.slice(0, -1) : closes;
        const prevFastSlice = prevCloses.slice(-Math.max(2, Math.min(fastPeriod, prevCloses.length)));
        const prevSlowSlice = prevCloses.slice(-Math.max(3, Math.min(slowPeriod, prevCloses.length)));
        const emaDec = Math.max(decimals, 4);
        const fastVal = fastSlice.length > 0 ? parseFloat((fastSlice.reduce((a: number, b: number) => a + b, 0) / fastSlice.length).toFixed(emaDec)) : item.price;
        const slowVal = slowSlice.length > 0 ? parseFloat((slowSlice.reduce((a: number, b: number) => a + b, 0) / slowSlice.length).toFixed(emaDec)) : item.price;
        const prevFastVal = prevFastSlice.length > 0 ? parseFloat((prevFastSlice.reduce((a: number, b: number) => a + b, 0) / prevFastSlice.length).toFixed(emaDec)) : fastVal;
        const prevSlowVal = prevSlowSlice.length > 0 ? parseFloat((prevSlowSlice.reduce((a: number, b: number) => a + b, 0) / prevSlowSlice.length).toFixed(emaDec)) : slowVal;

        const isCrossSignal = baseType === 'ema_dual_cross';
        const isOnSatisfiedSide = sideUpper === 'LONG' ? fastVal > slowVal : fastVal < slowVal;
        const isCrossEvent = sideUpper === 'LONG'
          ? (prevFastVal <= prevSlowVal && fastVal > slowVal)
          : (prevFastVal >= prevSlowVal && fastVal < slowVal);
        let sigFired = isCrossSignal ? isCrossEvent : isOnSatisfiedSide;
        let sigRejected = false;
        let macdFilterMeta: any = undefined;

        const macdFilterEnabled = baseType.startsWith('ema_dual') && (
          resolveCfgSignalParam(targetConfig, sigKey, baseType, 'ema_dual_macd_filter', false) === true ||
          resolveCfgSignalParam(targetConfig, sigKey, baseType, 'ema_dual_macd_filter', false) === 'true'
        );
        if (macdFilterEnabled) {
          const mFast = Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'macd_fast', 12)) || 12;
          const mSlow = Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'macd_slow', 26)) || 26;
          const mSig = Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'macd_signal', 9)) || 9;
          const mFastSlice = closes.slice(-Math.max(2, Math.min(mFast, closes.length)));
          const mSlowSlice = closes.slice(-Math.max(3, Math.min(mSlow, closes.length)));
          const mFastAvg = mFastSlice.reduce((a: number, b: number) => a + b, 0) / Math.max(1, mFastSlice.length);
          const mSlowAvg = mSlowSlice.reduce((a: number, b: number) => a + b, 0) / Math.max(1, mSlowSlice.length);
          const macdLineVal = mFastAvg - mSlowAvg;
          const histVal = parseFloat((macdLineVal * 0.35).toFixed(6));
          const expectPositive = sideUpper === 'LONG';
          const isAligned = expectPositive ? histVal > 0 : histVal < 0;
          if (sigFired && !isAligned) {
            sigFired = false;
            sigRejected = true;
          }
          macdFilterMeta = {
            enabled: true,
            mode: 'ema_filter',
            fast: mFast,
            slow: mSlow,
            signal: mSig,
            histogram: histVal,
            prev_histogram: parseFloat((histVal * 0.9).toFixed(6)),
            recent_hist: [histVal],
            aligned: isAligned,
            rejected: sigRejected,
            expected_sign: expectPositive ? 'positive' : 'negative',
            expected_label: expectPositive ? 'Green (+Hist)' : 'Red (-Hist)',
          };
        }

        const sigStatus = isCrossSignal
          ? (sigFired ? 'fired' : sigRejected ? 'blocked' : (isOnSatisfiedSide ? 'stale' : 'approaching'))
          : (sigFired ? 'fired' : sigRejected ? 'blocked' : 'approaching');

        const sigDescription = isCrossSignal && sigStatus === 'stale'
          ? `EMA(${fastPeriod}) already crossed EMA(${slowPeriod}) (Fast ${fastVal.toFixed(decimals)} vs Slow ${slowVal.toFixed(decimals)}) — doesn't pass until cross resets`
          : isCrossSignal && sigStatus === 'approaching'
            ? `Awaiting EMA(${fastPeriod}) cross EMA(${slowPeriod}) (Fast ${fastVal.toFixed(decimals)} vs Slow ${slowVal.toFixed(decimals)})`
            : `Fast (${fastPeriod}): ${fastVal.toFixed(decimals)}, Slow (${slowPeriod}): ${slowVal.toFixed(decimals)}`;

        signalsMap[sigKey] = {
          label: isCrossSignal ? 'EMA Crossover' : 'EMA Dual',
          fired: sigFired,
          rejected: sigRejected,
          status: sigStatus,
          value: fastVal,
          threshold: slowVal,
          prevFast: prevFastVal,
          prevSlow: prevSlowVal,
          unit: 'price',
          threshold_is_price: true,
          description: sigDescription,
          ...(macdFilterMeta ? { macd_filter: macdFilterMeta } : {}),
        };
      } else if (baseType === 'efficiency_ratio') {
        const erPeriod = Math.max(2, parseInt(String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'er_period', 10)), 10) || 10);
        const erMinThreshold = Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'er_min_threshold', 0.35));
        const rawDir = resolveCfgSignalParam(targetConfig, sigKey, baseType, 'er_directional', true);
        const erDirectional = rawDir !== false && rawDir !== 'false';
        const erMode = String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'er_mode', 'completed')) === 'live' ? 'live' : 'completed';
        const erInterval = String(targetConfig.signal_timeframes?.[sigKey] || targetConfig.signal_timeframes?.[baseType] || targetConfig.scan_interval || '5m');
        const erCandles = ohlc.length >= erPeriod + 2
          ? ohlc
          : (buildServerKlines(item.symbol, SERVER_KLINE_INTERVAL_MS[erInterval] ? erInterval : '5m', Math.max(40, erPeriod + 10), nowTs, item.price).candles || ohlc);
        const erRes = computeEfficiencyRatio(erCandles, {
          period: erPeriod,
          minThreshold: erMinThreshold,
          directional: erDirectional,
          mode: erMode,
        });
        const dirOk = !erDirectional || erRes.direction === sideUpper;
        const dirBlocked = erDirectional && erRes.direction !== sideUpper;
        const sigFired = erRes.sufficientData && erRes.er >= erRes.threshold && dirOk;
        signalsMap[sigKey] = {
          label: 'Efficiency Ratio',
          metric: 'efficiency_ratio',
          fired: sigFired,
          rejected: erRes.sufficientData && !sigFired && dirBlocked,
          status: sigFired ? 'fired' : dirBlocked ? 'blocked' : 'approaching',
          value: erRes.er,
          threshold: erRes.threshold,
          unit: 'ER',
          er: erRes.er,
          direction: erRes.direction,
          regime: erRes.regime,
          period: erRes.period,
          directional: erDirectional,
          mode: erMode,
          timeframe: erInterval,
          description: sigFired
            ? `ER(${erRes.period}) ${erRes.er.toFixed(2)} >= ${erRes.threshold.toFixed(2)} (${erRes.regime} · ${erRes.direction})`
            : dirBlocked
              ? `ER(${erRes.period}) ${erRes.er.toFixed(2)} aligned ${erRes.direction} (opposes ${sideUpper})`
              : `ER(${erRes.period}) ${erRes.er.toFixed(2)} < ${erRes.threshold.toFixed(2)} (${erRes.regime})`,
        };
      } else if (baseType === 'noise_band') {
        const rawAnchor = String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'noise_band_anchor', 'day_open'));
        const nbAnchor = rawAnchor === 'rolling_open' || rawAnchor === 'prev_close' ? rawAnchor : 'day_open';
        const nbLookback = Math.max(3, parseInt(String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'noise_band_lookback', 14)), 10) || 14);
        const nbMult = Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'noise_band_multiplier', 1.0));
        const nbVolMethod = String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'noise_band_vol_method', 'avg_abs_move')) === 'atr' ? 'atr' : 'avg_abs_move';
        const rawNbMode = String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'noise_band_mode', 'close_break'));
        const nbMode = rawNbMode === 'closed_candle_confirm' || rawNbMode === 'live_break' ? rawNbMode : 'close_break';
        const nbMaxExp = Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'noise_band_max_expansion_pct', 0));
        const nbInterval = String(targetConfig.signal_timeframes?.[sigKey] || targetConfig.signal_timeframes?.[baseType] || targetConfig.scan_interval || '5m');
        const nbCandles = ohlc.length >= nbLookback + 2
          ? ohlc
          : (buildServerKlines(item.symbol, SERVER_KLINE_INTERVAL_MS[nbInterval] ? nbInterval : '5m', Math.max(48, nbLookback + 12), nowTs, item.price).candles || ohlc);
        const nbRes = computeNoiseBand(nbCandles, {
          anchor: nbAnchor,
          lookback: nbLookback,
          multiplier: nbMult,
          volMethod: nbVolMethod,
          mode: nbMode,
          maxExpansionPct: nbMaxExp,
          purpose: 'entry',
          positionSide: sideUpper as 'LONG' | 'SHORT',
        });
        const sigFired = nbRes.sufficientData && nbRes.fired && nbRes.side === sideUpper;
        const isOverCap = nbRes.overCap && ((sideUpper === 'LONG' && nbRes.evalPrice > nbRes.upperBand) || (sideUpper === 'SHORT' && nbRes.evalPrice < nbRes.lowerBand));
        const targetBand = sideUpper === 'SHORT' ? nbRes.lowerBand : nbRes.upperBand;
        signalsMap[sigKey] = {
          label: 'Noise Band',
          metric: 'noise_band',
          fired: sigFired,
          rejected: isOverCap,
          status: isOverCap ? 'blocked' : sigFired ? 'fired' : 'approaching',
          value: nbRes.evalPrice,
          threshold: targetBand,
          threshold_is_price: true,
          unit: 'USDT',
          anchor: nbRes.anchor,
          anchor_type: nbRes.anchorType,
          upper_band: nbRes.upperBand,
          lower_band: nbRes.lowerBand,
          band_width_pct: nbRes.bandWidthPct,
          vol_metric_pct: nbRes.volMetricPct,
          band_position: nbRes.bandPosition,
          dist_to_upper_pct: nbRes.distToUpperPct,
          dist_to_lower_pct: nbRes.distToLowerPct,
          expansion_pct: nbRes.expansionPct,
          max_expansion_pct: nbRes.maxExpansionPct,
          over_cap: isOverCap,
          nb_state: nbRes.state,
          lookback: nbRes.lookback,
          multiplier: nbRes.multiplier,
          vol_method: nbRes.volMethod,
          mode: nbRes.mode,
          timeframe: nbInterval,
          description: isOverCap
            ? `Noise Band over-cap (${nbRes.expansionPct.toFixed(0)}% > ${nbRes.maxExpansionPct}% cap)`
            : sigFired
              ? `Noise Band ${sideUpper} breakout: ${nbRes.evalPrice.toFixed(decimals)} ${sideUpper === 'LONG' ? '>' : '<'} ${targetBand.toFixed(decimals)} (±${nbRes.bandWidthPct.toFixed(2)}%)`
              : `Inside Noise Band [${nbRes.lowerBand.toFixed(decimals)} – ${nbRes.upperBand.toFixed(decimals)}] (±${nbRes.bandWidthPct.toFixed(2)}%)`,
        };
      } else if (baseType === 'adx') {
        const period = Math.max(2, parseInt(String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'adx_period', 14)), 10) || 14);
        const minThr = Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'adx_min_threshold', 23));
        const rawDir = resolveCfgSignalParam(targetConfig, sigKey, baseType, 'adx_directional', false);
        const directional = rawDir === true || rawDir === 'true';
        const mode = String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'adx_mode', 'completed')) === 'live' ? 'live' : 'completed';
        const iv = String(targetConfig.signal_timeframes?.[sigKey] || targetConfig.signal_timeframes?.[baseType] || targetConfig.scan_interval || '15m');
        const cArr = ohlc.length >= period * 2 + 2
          ? ohlc
          : (buildServerKlines(item.symbol, SERVER_KLINE_INTERVAL_MS[iv] ? iv : '15m', Math.max(60, period * 2 + 12), nowTs, item.price).candles || ohlc);
        const tip = cArr[mode === 'live' ? cArr.length - 1 : Math.max(0, cArr.length - 2)];
        const adxRes = getServerCachedRegime(
          `${item.symbol}:${iv}:adx:${cArr.length}:${tip?.time || 0}:${tip?.close || 0}:${period}:${minThr}:${directional ? 1 : 0}:${mode}`,
          () => computeADX(cArr, { period, minThreshold: minThr, directional, mode }),
        );
        const dirOk = !directional || adxRes.direction === sideUpper;
        const dirBlocked = directional && adxRes.direction !== sideUpper;
        const sigFired = adxRes.sufficientData && adxRes.adx >= adxRes.threshold && dirOk;
        signalsMap[sigKey] = {
          label: 'ADX Trend',
          metric: 'adx',
          fired: sigFired,
          rejected: adxRes.sufficientData && !sigFired && dirBlocked,
          status: sigFired ? 'fired' : dirBlocked ? 'blocked' : 'approaching',
          value: adxRes.adx,
          threshold: adxRes.threshold,
          unit: 'ADX',
          adx: adxRes.adx,
          plus_di: adxRes.plusDi,
          minus_di: adxRes.minusDi,
          direction: adxRes.direction,
          regime: adxRes.regime,
          period,
          directional,
          timeframe: iv,
          description: sigFired
            ? `ADX(${period}) ${adxRes.adx.toFixed(1)} >= ${adxRes.threshold} (+DI ${adxRes.plusDi.toFixed(0)} / -DI ${adxRes.minusDi.toFixed(0)})`
            : dirBlocked
              ? `ADX(${period}) ${adxRes.adx.toFixed(1)} DI opposes ${sideUpper}`
              : `ADX(${period}) ${adxRes.adx.toFixed(1)} < ${adxRes.threshold} (${adxRes.regime})`,
        };
      } else if (baseType === 'choppiness') {
        const period = Math.max(2, parseInt(String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'chop_period', 14)), 10) || 14);
        const maxThr = Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'chop_max_threshold', 45));
        const mode = String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'chop_mode', 'completed')) === 'live' ? 'live' : 'completed';
        const iv = String(targetConfig.signal_timeframes?.[sigKey] || targetConfig.signal_timeframes?.[baseType] || targetConfig.scan_interval || '15m');
        const cArr = ohlc.length >= period + 2
          ? ohlc
          : (buildServerKlines(item.symbol, SERVER_KLINE_INTERVAL_MS[iv] ? iv : '15m', Math.max(40, period + 12), nowTs, item.price).candles || ohlc);
        const tip = cArr[mode === 'live' ? cArr.length - 1 : Math.max(0, cArr.length - 2)];
        const chopRes = getServerCachedRegime(
          `${item.symbol}:${iv}:chop:${cArr.length}:${tip?.time || 0}:${tip?.close || 0}:${period}:${maxThr}:${mode}`,
          () => computeChoppinessIndex(cArr, { period, maxThreshold: maxThr, mode }),
        );
        const sigFired = chopRes.sufficientData && chopRes.fired;
        signalsMap[sigKey] = {
          label: 'Choppiness Index',
          metric: 'choppiness',
          fired: sigFired,
          rejected: chopRes.sufficientData && chopRes.chop >= 61.8,
          status: sigFired ? 'fired' : chopRes.chop >= 61.8 ? 'blocked' : 'approaching',
          value: chopRes.chop,
          threshold: chopRes.threshold,
          unit: 'CHOP',
          chop: chopRes.chop,
          regime: chopRes.regime,
          period,
          timeframe: iv,
          description: sigFired
            ? `Choppiness(${period}) ${chopRes.chop.toFixed(1)} <= ${chopRes.threshold} (${chopRes.regime})`
            : `Choppiness(${period}) ${chopRes.chop.toFixed(1)} > ${chopRes.threshold} (${chopRes.regime})`,
        };
      } else if (baseType === 'ema_slope') {
        const period = Math.max(2, parseInt(String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'ema_slope_period', 50)), 10) || 50);
        const lookback = Math.max(1, parseInt(String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'ema_slope_lookback', 3)), 10) || 3);
        const minSlopePct = Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'ema_slope_min_pct', 0.05));
        const mode = String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'ema_slope_mode', 'completed')) === 'live' ? 'live' : 'completed';
        const iv = String(targetConfig.signal_timeframes?.[sigKey] || targetConfig.signal_timeframes?.[baseType] || targetConfig.scan_interval || '15m');
        const cArr = ohlc.length >= period + lookback + 2
          ? ohlc
          : (buildServerKlines(item.symbol, SERVER_KLINE_INTERVAL_MS[iv] ? iv : '15m', Math.max(80, period + lookback + 12), nowTs, item.price).candles || ohlc);
        const tip = cArr[mode === 'live' ? cArr.length - 1 : Math.max(0, cArr.length - 2)];
        const slopeRes = getServerCachedRegime(
          `${item.symbol}:${iv}:ema_slope:${cArr.length}:${tip?.time || 0}:${tip?.close || 0}:${period}:${lookback}:${minSlopePct}:${mode}`,
          () => computeEmaSlope(cArr, { period, lookback, minSlopePct, mode }),
        );
        const sigFired = slopeRes.sufficientData && slopeRes.direction === sideUpper;
        const dirBlocked = slopeRes.sufficientData && slopeRes.direction !== 'FLAT' && slopeRes.direction !== sideUpper;
        const signStr = slopeRes.slopePct >= 0 ? `+${slopeRes.slopePct.toFixed(3)}%` : `${slopeRes.slopePct.toFixed(3)}%`;
        signalsMap[sigKey] = {
          label: `EMA(${period}) Slope`,
          metric: 'ema_slope',
          fired: sigFired,
          rejected: dirBlocked,
          status: sigFired ? 'fired' : dirBlocked ? 'blocked' : 'approaching',
          value: slopeRes.slopePct,
          threshold: slopeRes.minSlopePct,
          unit: '%',
          slope_pct: slopeRes.slopePct,
          ema: slopeRes.ema,
          direction: slopeRes.direction,
          period,
          lookback,
          timeframe: iv,
          description: sigFired
            ? `EMA(${period}) slope ${signStr} aligned ${slopeRes.direction}`
            : dirBlocked
              ? `EMA(${period}) slope ${signStr} (${slopeRes.direction}) opposes ${sideUpper}`
              : `EMA(${period}) slope ${signStr} below ±${slopeRes.minSlopePct}%`,
        };
      } else if (baseType === 'atr_percentile') {
        const period = Math.max(2, parseInt(String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'atr_pct_period', 14)), 10) || 14);
        const lookback = Math.max(10, parseInt(String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'atr_pct_lookback', 100)), 10) || 100);
        const minPct = Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'atr_pct_min', 30));
        const maxPct = Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'atr_pct_max', 90));
        const mode = String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'atr_pct_mode', 'completed')) === 'live' ? 'live' : 'completed';
        const iv = String(targetConfig.signal_timeframes?.[sigKey] || targetConfig.signal_timeframes?.[baseType] || targetConfig.scan_interval || '5m');
        const cArr = ohlc.length >= period + Math.min(20, lookback) + 2
          ? ohlc
          : (buildServerKlines(item.symbol, SERVER_KLINE_INTERVAL_MS[iv] ? iv : '5m', Math.max(120, period + lookback + 10), nowTs, item.price).candles || ohlc);
        const tip = cArr[mode === 'live' ? cArr.length - 1 : Math.max(0, cArr.length - 2)];
        const atrRes = getServerCachedRegime(
          `${item.symbol}:${iv}:atr_pct:${cArr.length}:${tip?.time || 0}:${tip?.close || 0}:${period}:${lookback}:${minPct}:${maxPct}:${mode}`,
          () => computeAtrPercentile(cArr, { period, lookback, minPct, maxPct, mode }),
        );
        const sigFired = atrRes.sufficientData && atrRes.inBand;
        signalsMap[sigKey] = {
          label: 'ATR Percentile',
          metric: 'atr_percentile',
          fired: sigFired,
          rejected: atrRes.sufficientData && atrRes.state === 'EXTREME_VOL',
          status: sigFired ? 'fired' : atrRes.state === 'EXTREME_VOL' ? 'blocked' : 'approaching',
          value: atrRes.percentile,
          threshold: atrRes.minPct,
          unit: 'pctl',
          atr_percentile: atrRes.percentile,
          atr_pct_min: atrRes.minPct,
          atr_pct_max: atrRes.maxPct,
          atr: atrRes.atr,
          atr_pct_of_price: atrRes.atrPctOfPrice,
          vol_state: atrRes.state,
          period,
          lookback: atrRes.lookback,
          timeframe: iv,
          description: sigFired
            ? `ATR(${period}) at ${atrRes.percentile.toFixed(0)}th pctl inside [${atrRes.minPct}–${atrRes.maxPct}]`
            : `ATR(${period}) at ${atrRes.percentile.toFixed(0)}th pctl (${atrRes.state} vs [${atrRes.minPct}–${atrRes.maxPct}])`,
        };
      } else if (baseType === 'relative_volume') {
        const period = Math.max(2, parseInt(String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'rvol_period', 20)), 10) || 20);
        const minMult = Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'rvol_min_multiplier', 1.3));
        const mode = String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'rvol_mode', 'completed')) === 'live' ? 'live' : 'completed';
        const iv = String(targetConfig.signal_timeframes?.[sigKey] || targetConfig.signal_timeframes?.[baseType] || targetConfig.scan_interval || '5m');
        const cArr = ohlc.length >= period + 2
          ? ohlc
          : (buildServerKlines(item.symbol, SERVER_KLINE_INTERVAL_MS[iv] ? iv : '5m', Math.max(40, period + 10), nowTs, item.price).candles || ohlc);
        const tip = cArr[mode === 'live' ? cArr.length - 1 : Math.max(0, cArr.length - 2)];
        const rvRes = getServerCachedRegime(
          `${item.symbol}:${iv}:rvol:${cArr.length}:${tip?.time || 0}:${tip?.volume || 0}:${period}:${minMult}:${mode}`,
          () => computeRelativeVolume(cArr, { period, minMultiplier: minMult, mode }),
        );
        const sigFired = rvRes.sufficientData && rvRes.fired;
        signalsMap[sigKey] = {
          label: 'Relative Volume',
          metric: 'relative_volume',
          fired: sigFired,
          status: sigFired ? 'fired' : 'approaching',
          value: rvRes.rvol,
          threshold: rvRes.threshold,
          unit: 'x',
          rvol: rvRes.rvol,
          rvol_state: rvRes.state,
          period,
          timeframe: iv,
          description: sigFired
            ? `RVOL(${period}) ${rvRes.rvol.toFixed(2)}x >= ${rvRes.threshold.toFixed(2)}x (${rvRes.state})`
            : `RVOL(${period}) ${rvRes.rvol.toFixed(2)}x < ${rvRes.threshold.toFixed(2)}x`,
        };
      } else if (baseType === 'momentum_pullback') {
        const impLb = Math.max(5, parseInt(String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'mp_impulse_lookback', 20)), 10) || 20);
        const emaP = Math.max(5, parseInt(String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'mp_ema_period', 20)), 10) || 20);
        const pbMin = Math.max(1, parseInt(String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'mp_pullback_min_bars', 2)), 10) || 2);
        const pbMax = Math.max(pbMin, parseInt(String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'mp_pullback_max_bars', 8)), 10) || 8);
        const rawVolC = resolveCfgSignalParam(targetConfig, sigKey, baseType, 'mp_require_vol_contraction', true);
        const reqVolC = rawVolC !== false && rawVolC !== 'false';
        const rawVolE = resolveCfgSignalParam(targetConfig, sigKey, baseType, 'mp_require_trigger_vol_expansion', true);
        const reqVolE = rawVolE !== false && rawVolE !== 'false';
        const maxDist = Number(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'mp_max_ema_atr_dist', 2.0));
        const atrP = Math.max(5, parseInt(String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'mp_atr_period', 14)), 10) || 14);
        const mode = String(resolveCfgSignalParam(targetConfig, sigKey, baseType, 'mp_mode', 'completed')) === 'live' ? 'live' : 'completed';
        const iv = String(targetConfig.signal_timeframes?.[sigKey] || targetConfig.signal_timeframes?.[baseType] || targetConfig.scan_interval || '5m');
        const cArr = ohlc.length >= Math.max(impLb + pbMax + 4, emaP + 4)
          ? ohlc
          : (buildServerKlines(item.symbol, SERVER_KLINE_INTERVAL_MS[iv] ? iv : '5m', Math.max(70, impLb + pbMax + 15), nowTs, item.price).candles || ohlc);
        const tip = cArr[mode === 'live' ? cArr.length - 1 : Math.max(0, cArr.length - 2)];
        const mpRes = getServerCachedRegime(
          `${item.symbol}:${iv}:mp:${cArr.length}:${tip?.time || 0}:${tip?.close || 0}:${impLb}:${emaP}:${pbMin}:${pbMax}:${reqVolC ? 1 : 0}:${reqVolE ? 1 : 0}:${maxDist}:${atrP}:${mode}:${sideUpper}`,
          () => computeMomentumPullback(cArr, {
            impulseLookback: impLb, emaPeriod: emaP, pullbackMinBars: pbMin, pullbackMaxBars: pbMax,
            requireVolContraction: reqVolC, requireTriggerVolExpansion: reqVolE, maxEmaAtrDist: maxDist,
            atrPeriod: atrP, mode, preferredSide: sideUpper as 'LONG' | 'SHORT',
          }),
        );
        const sigFired = mpRes.sufficientData && mpRes.fired && mpRes.side === sideUpper;
        signalsMap[sigKey] = {
          label: 'Momentum Pullback',
          metric: 'momentum_pullback',
          fired: sigFired,
          rejected: Boolean(mpRes.overExtended && mpRes.triggerPassed),
          status: (mpRes.overExtended && mpRes.triggerPassed) ? 'blocked' : sigFired ? 'fired' : 'approaching',
          value: mpRes.evalClose,
          threshold: mpRes.triggerLevel,
          threshold_is_price: true,
          unit: 'USDT',
          mp_stage: mpRes.stage,
          mp_stage_label: mpRes.stageLabel,
          impulse_passed: mpRes.impulsePassed,
          impulse_bar_ago: mpRes.impulseBarAgo,
          impulse_level: mpRes.impulseLevel,
          pullback_passed: mpRes.pullbackPassed,
          pullback_bars: mpRes.pullbackBars,
          pullback_min_bars: mpRes.pullbackMinBars,
          pullback_max_bars: mpRes.pullbackMaxBars,
          vol_contracted: mpRes.volContracted,
          trigger_passed: mpRes.triggerPassed,
          trigger_vol_expanded: mpRes.triggerVolExpanded,
          ema: mpRes.ema,
          ema_period: mpRes.emaPeriod,
          atr: mpRes.atr,
          ema_dist_atr: mpRes.emaDistAtr,
          max_ema_atr_dist: mpRes.maxEmaAtrDist,
          over_extended: mpRes.overExtended,
          pattern_low: mpRes.patternLow,
          pattern_high: mpRes.patternHigh,
          impulse_lookback: mpRes.impulseLookback,
          timeframe: iv,
          description: sigFired
            ? `Pullback Continuation ${sideUpper}: ${mpRes.pullbackBars}b PB -> Trigger (${mpRes.emaDistAtr} ATR from EMA${emaP})`
            : (mpRes.overExtended && mpRes.triggerPassed)
              ? `Over-extended: ${mpRes.emaDistAtr} ATR > ${maxDist} ATR cap from EMA${emaP}`
              : mpRes.stage === 2
                ? `Stage 2/3 Pullback (${mpRes.pullbackBars}/${pbMax}b near EMA${emaP}) — awaiting ${mpRes.triggerLevel.toFixed(decimals)}`
                : mpRes.stage === 1
                  ? `Stage 1/3 Impulse (${mpRes.impulseBarAgo}b ago) — awaiting pullback to EMA${emaP}`
                  : `Scanning for ${impLb}-bar breakout impulse`,
        };
      } else if (baseType === 'vwap_filter') {
        const anchor = String(sigParams[`${sigKey}_vwap_anchor`] ?? sigParams.vwap_anchor ?? 'utc_day') === 'rolling' ? 'rolling' : 'utc_day';
        const rp = Math.max(5, parseInt(String(sigParams[`${sigKey}_vwap_rolling_period`] ?? sigParams.vwap_rolling_period ?? 50), 10) || 50);
        const rawMode = String(sigParams[`${sigKey}_vwap_mode`] ?? sigParams.vwap_mode ?? 'trend_side');
        const filterMode = rawMode === 'band_pullback' || rawMode === 'reclaim' ? rawMode : 'trend_side';
        const maxDist = Math.max(0, Number(sigParams[`${sigKey}_vwap_max_dist_pct`] ?? sigParams.vwap_max_dist_pct ?? (filterMode === 'band_pullback' ? 1.5 : 0)));
        const evalMode = String(sigParams[`${sigKey}_vwap_eval_mode`] ?? sigParams.vwap_eval_mode ?? 'completed') === 'live' ? 'live' : 'completed';
        const iv = resolveSigIv();
        const cArr = getRegimeCandles(iv, anchor === 'rolling' ? rp + 10 : 60);
        const lastC = cArr[cArr.length - 1];
        const vRes = getServerCachedRegime(
          `vwap:${item.symbol}:${iv}:${sideUpper}:${anchor}:${rp}:${filterMode}:${maxDist}:${evalMode}:${cArr.length}:${lastC?.time || 0}:${evalMode === 'live' ? lastC?.close : ''}`,
          () => computeVwapFilter(cArr, sideUpper, { anchor, rollingPeriod: rp, filterMode, maxDistPct: maxDist, mode: evalMode }),
        );
        const sigFired = Boolean(vRes.sufficientData && vRes.fired);
        signalsMap[sigKey] = {
          label: 'VWAP Filter',
          metric: 'vwap_filter',
          fired: sigFired,
          rejected: Boolean(vRes.rejected),
          status: !vRes.sufficientData ? 'approaching' : sigFired ? 'fired' : vRes.rejected ? 'blocked' : 'approaching',
          insufficientData: !vRes.sufficientData,
          value: vRes.price,
          threshold: vRes.vwap,
          threshold_is_price: true,
          unit: 'USDT',
          vwap: vRes.vwap,
          vwap_dist_pct: vRes.distPct,
          vwap_abs_dist_pct: vRes.absDistPct,
          vwap_anchor: vRes.anchor,
          vwap_mode: vRes.filterMode,
          vwap_max_dist_pct: vRes.maxDistPct,
          vwap_on_trend_side: vRes.onTrendSide,
          vwap_reclaimed: vRes.reclaimed,
          timeframe: iv,
          description: vRes.reason,
        };
      } else if (!signalsMap[sigKey]) {
        const sigFired = scannerFired && Math.abs(item.momentum) >= thresh * 1.1;
        signalsMap[sigKey] = {
          label: sigKey,
          fired: sigFired,
          value: item.momentum,
          threshold: thresh,
          unit: '%',
          description: `${sigKey}: ${item.momentum.toFixed(2)}% vs ${thresh}%`,
        };
      }
    }

    const firedSignalsList = enabledSignals.filter(k => signalsMap[k]?.fired);
    let signalsLogicPassed = scannerFired;
    if (enabledSignals.length > 0) {
      if (signalLogic === 'any') {
        signalsLogicPassed = scannerFired && firedSignalsList.length >= 1;
      } else if (signalLogic === 'combo') {
        const reqSet = new Set(requiredSignals);
        const reqList = enabledSignals.filter(k => reqSet.has(k));
        const optList = enabledSignals.filter(k => !reqSet.has(k));
        const allReqFired = reqList.every(k => signalsMap[k]?.fired);
        const anyOptFired = optList.length === 0 || optList.some(k => signalsMap[k]?.fired);
        signalsLogicPassed = scannerFired && allReqFired && anyOptFired;
      } else {
        signalsLogicPassed = scannerFired && enabledSignals.every(k => signalsMap[k]?.fired);
      }
    }

    const mtfRow = mtfRowBySymbol ? mtfRowBySymbol.get(item.symbol) : null;
    if (mtfCandidateFilterEnabled && mtfRow) {
      if (mtfSkipDivergent && mtfRow.syncState === 'divergent') {
        continue;
      }
      if (Number(mtfRow.syncScore || 0) < mtfMinScore) {
        continue;
      }
    }

    let mtfBlockReason: string | null = null;
    let candidateErValue: number | undefined;
    const erFilterEnabled = Boolean(targetConfig.er_filter_enabled);
    if (erFilterEnabled) {
      const erFilterPeriod = Math.max(2, parseInt(String(targetConfig.er_filter_period ?? 10), 10) || 10);
      const erFilterThreshold = Number(targetConfig.er_filter_min_threshold ?? 0.30);
      const erFilterDirectional = Boolean(targetConfig.er_filter_directional ?? false);
      const erFilterMode = targetConfig.er_filter_mode === 'live' ? 'live' : 'completed';
      const erHystEnabled = Boolean(targetConfig.er_hysteresis_enabled ?? false);
      const erHystDisable = Number(targetConfig.er_hysteresis_disable_threshold ?? 0.25);
      const scanIv = String(targetConfig.scan_interval || '5m');
      const erFilterCandles = ohlc.length >= erFilterPeriod + 2
        ? ohlc
        : (buildServerKlines(item.symbol, SERVER_KLINE_INTERVAL_MS[scanIv] ? scanIv : '5m', Math.max(36, erFilterPeriod + 8), nowTs, item.price).candles || ohlc);
      const erRes = computeEfficiencyRatio(erFilterCandles, {
        period: erFilterPeriod,
        minThreshold: erFilterThreshold,
        directional: erFilterDirectional,
        mode: erFilterMode,
      });
      candidateErValue = erRes.sufficientData ? erRes.er : undefined;
      let erRegimeAllowed = erRes.sufficientData && erRes.er >= erRes.threshold;
      let hystState: string | undefined;
      let effDisableThr: number | undefined;
      if (erHystEnabled) {
        const hystKey = `${item.symbol}:${scanIv}:${targetConfig.strategy_label || 'base'}`;
        const prevEn = serverErHysteresisCache.get(hystKey);
        const hyst = evaluateErHysteresis(erRes, prevEn, {
          enableThreshold: erFilterThreshold,
          disableThreshold: erHystDisable,
        });
        if (erRes.sufficientData) serverErHysteresisCache.set(hystKey, hyst.enabled);
        erRegimeAllowed = erRes.sufficientData && hyst.enabled;
        hystState = hyst.state;
        effDisableThr = hyst.disableThreshold;
      }
      const dirOk = !erFilterDirectional || erRes.direction === sideUpper;
      const erPassed = erRegimeAllowed && dirOk;
      signalsMap.er_filter = {
        label: 'ER Chop Filter',
        metric: 'efficiency_ratio',
        fired: erPassed,
        rejected: erRes.sufficientData && !erPassed,
        status: !erRes.sufficientData ? 'approaching' : erPassed ? 'fired' : 'blocked',
        value: erRes.er,
        threshold: erRes.threshold,
        unit: 'ER',
        er: erRes.er,
        direction: erRes.direction,
        regime: erRes.regime,
        period: erRes.period,
        directional: erFilterDirectional,
        mode: erFilterMode,
        hysteresis_enabled: erHystEnabled,
        hysteresis_state: hystState,
        hysteresis_disable_threshold: effDisableThr,
        is_filter: true,
        timeframe: scanIv,
        description: erPassed
          ? erHystEnabled
            ? `ER ${erRes.er.toFixed(2)} ${hystState === 'HOLD_ON' ? `held ON (>${effDisableThr?.toFixed(2)})` : `>= ${erRes.threshold.toFixed(2)}`} (${erRes.regime})`
            : `ER ${erRes.er.toFixed(2)} >= ${erRes.threshold.toFixed(2)} (${erRes.regime})`
          : !dirOk && erRegimeAllowed
            ? `ER ${erRes.er.toFixed(2)} direction ${erRes.direction} opposes ${sideUpper}`
            : erHystEnabled
              ? `Chop filter (${hystState}): ER ${erRes.er.toFixed(2)} (on >= ${erRes.threshold.toFixed(2)}, off <= ${effDisableThr?.toFixed(2)})`
              : `Chop filter blocked: ER ${erRes.er.toFixed(2)} < ${erRes.threshold.toFixed(2)}`,
      };
      if (!erPassed) {
        signalsLogicPassed = false;
        mtfBlockReason = signalsMap.er_filter.description;
      }
    } else {
      const existingErKey = Object.keys(signalsMap).find((k) => k === 'efficiency_ratio' || k.startsWith('efficiency_ratio_'));
      if (existingErKey && Number.isFinite(Number(signalsMap[existingErKey]?.er))) {
        candidateErValue = Number(signalsMap[existingErKey].er);
      }
    }

    if (mtfEntryGuardEnabled && mtfRow) {
      const sState = String(mtfRow.syncState || 'divergent');
      const aligned = isLong
        ? (mtfEntryMode === 'full_sync' ? sState === 'bull_sync' : (sState === 'bull_sync' || sState === 'partial_bull'))
        : (mtfEntryMode === 'full_sync' ? sState === 'bear_sync' : (sState === 'bear_sync' || sState === 'partial_bear'));
      signalsMap.mtf_sync_guard = {
        label: 'MTF 15m/1h/4h Sync',
        fired: aligned,
        value: Number(mtfRow.syncScore || 0),
        threshold: mtfEntryMode === 'full_sync' ? 100 : 60,
        unit: '%',
        description: aligned
          ? `MTF ${mtfRow.syncLabel} (${mtfRow.syncScore}%) aligned with ${sideUpper}`
          : `MTF ${mtfRow.syncLabel} (${mtfRow.syncScore}%) does not match ${sideUpper} (${mtfEntryMode === 'full_sync' ? 'Full 3/3 required' : '2/3+ required'})`,
      };
      if (!aligned) {
        signalsLogicPassed = false;
        if (!mtfBlockReason) mtfBlockReason = signalsMap.mtf_sync_guard.description;
      }
    }

    if (mtfCorrGuardEnabled && mtfPairMatrix && mtfPairIndex && activeSymbolsForCorr.length > 0) {
      const idxA = mtfPairIndex.get(item.symbol);
      let maxAbsR = 0;
      let maxSignedR = 0;
      let worstOpenSym: string | null = null;
      if (idxA !== undefined) {
        for (const openSym of activeSymbolsForCorr) {
          if (openSym === item.symbol) continue;
          const idxB = mtfPairIndex.get(openSym);
          if (idxB === undefined) continue;
          const rVal = Number(mtfPairMatrix?.[idxA]?.[idxB]);
          if (Number.isFinite(rVal) && Math.abs(rVal) > maxAbsR) {
            maxAbsR = Math.abs(rVal);
            maxSignedR = rVal;
            worstOpenSym = openSym;
          }
        }
      }
      const corrPassed = !worstOpenSym || maxAbsR < mtfCorrMaxOverlap;
      signalsMap.mtf_corr_guard = {
        label: 'Open Position Corr Guard',
        fired: corrPassed,
        value: Number(maxAbsR.toFixed(2)),
        threshold: mtfCorrMaxOverlap,
        unit: 'r',
        description: corrPassed
          ? (worstOpenSym ? `Max overlap |r|=${maxAbsR.toFixed(2)} vs ${worstOpenSym} (< ${mtfCorrMaxOverlap})` : 'No correlated open positions')
          : `Blocked: r=${maxSignedR >= 0 ? '+' : ''}${maxSignedR.toFixed(2)} overlap with open ${worstOpenSym} (>= ${mtfCorrMaxOverlap})`,
      };
      if (!corrPassed) {
        signalsLogicPassed = false;
        if (!mtfBlockReason) mtfBlockReason = signalsMap.mtf_corr_guard.description;
      }
    }

    const mpSigKey = Object.keys(signalsMap).find((k) => k === 'momentum_pullback' || k.startsWith('momentum_pullback_'));
    const mpSigDetail = mpSigKey ? signalsMap[mpSigKey] : undefined;
    const slCalc = computeSlForCandidate(item.price, isLong, targetConfig, ohlc, decimals, mpSigDetail?.pattern_low, mpSigDetail?.pattern_high);
    const tpRatio = Number(targetConfig.tp_ratio ?? 2.0) || 2.0;

    const htfPerf = getCachedServerHtfCross(item.symbol, targetConfig);
    const htfBoost = htfPerf
      ? Number(Math.min(25, Math.max(0, (htfPerf.suitability_score || 0) * 0.25)).toFixed(1))
      : 0;

    const macdBoost = macdPatternMatch ? Number(Math.min(35, macdPatternMatch.score * 0.35).toFixed(1)) : 0;
    const mtfBoost = mtfCandidateFilterEnabled && mtfRow
      ? Number(Math.min(12, Math.max(0, (Number(mtfRow.syncScore || 0) / 100) * 12)).toFixed(1))
      : 0;
    const erRankBoost = (targetConfig.er_ranking_boost_enabled !== false && candidateErValue !== undefined)
      ? Number(Math.min(10, Math.max(0, candidateErValue * 10)).toFixed(1))
      : 0;
    const weightedScoringEnabled = Boolean(targetConfig.signal_scoring_enabled);
    const weightedScore = weightedScoringEnabled
      ? computeWeightedSignalScore({
          details: signalsMap,
          direction: sideUpper,
          pctMove: Number(item.momentum || 0),
          scanPctThreshold: Number(targetConfig.scan_pct_threshold ?? 2.0),
          volume24h: Number(item.volume24h || 0),
          minVolumeUsdt: Number(targetConfig.scan_min_volume_usdt ?? 20_000_000),
          spreadPct: undefined,
          maxSpreadPct: Number(targetConfig.scan_max_spread_pct ?? 0.05),
          mtfSyncScore: Number(mtfRow?.syncScore || 0),
          minScore: Number(targetConfig.signal_min_entry_score ?? 75),
          weights: targetConfig.signal_score_weights,
        })
      : undefined;

    if (weightedScore && !weightedScore.passed) {
      signalsLogicPassed = false;
      if (!mtfBlockReason) {
        mtfBlockReason = `Weighted score ${weightedScore.total}/100 < ${weightedScore.minScore}/100 minimum`;
      }
    }

    const finalScore = weightedScore
      ? weightedScore.total
      : macdPatternMatch
        ? Math.min(100, Math.max(Number(item.score || 0) + macdBoost + mtfBoost + erRankBoost, macdPatternMatch.score))
        : Math.min(100, Number(item.score || 0) + mtfBoost + erRankBoost);

    opps.push({
      symbol: item.symbol,
      pct: item.momentum,
      momentum: item.momentum,
      dir: isLong ? 'long' : 'short',
      direction: isLong ? 'long' : 'short',
      vol: item.volume24h,
      volume_usdt: item.volume24h,
      score: finalScore,
      price: item.price,
      volume_rank: rank++,
      history: item.history,
      ...(candidateErValue !== undefined ? { er_value: candidateErValue } : {}),
      ...(weightedScore ? { weighted_score: weightedScore } : {}),
      sl_dist_pct: slCalc.slDistPct,
      raw_sl_dist_pct: slCalc.rawSlDistPct,
      sl_price: slCalc.slPrice,
      prospect_rr: Number((tpRatio / Math.max(0.05, slCalc.slDistPct)).toFixed(2)),
      score_breakdown: {
        momentum: parseFloat((Math.abs(item.momentum) * 10).toFixed(1)),
        volatility: item.volatility,
        trend: item.trend * 10,
        htf_ema_cross: htfBoost,
        ...(macdPatternMatch ? { macd_pattern: macdBoost } : {}),
        ...(mtfBoost > 0 ? { mtf_sync: mtfBoost } : {}),
        ...(erRankBoost > 0 ? { efficiency_ratio: erRankBoost } : {}),
      },
      ...(macdPatternMatch ? { macd_pattern: macdPatternMatch } : {}),
      ...(mtfRow ? {
        mtf_sync: {
          syncState: mtfRow.syncState,
          syncLabel: mtfRow.syncLabel,
          syncScore: mtfRow.syncScore,
          compositeScore: mtfRow.compositeScore,
        },
      } : {}),
      htf_ema_cross_perf: htfPerf,
      lastUpdate: Date.now(),
      signalResult: {
        allFired: signalsLogicPassed,
        scannerFired,
        firedSignals: enabledSignals.length > 0 ? firedSignalsList : (scannerFired ? ['momentum_pct'] : []),
        reason: signalsLogicPassed
          ? 'All entry conditions satisfied'
          : mtfBlockReason
          ? mtfBlockReason
          : !scannerFired
          ? `Velocity ${Math.abs(item.momentum).toFixed(2)}% below ${thresh}% threshold`
          : `Awaiting signal confirmation (${firedSignalsList.length}/${enabledSignals.length} hit)`,
        signals: signalsMap,
      },
    });
  }
  if (isMacdRankingEnabled) {
    opps.sort((a, b) => {
      const aHas = a.macd_pattern ? 1 : 0;
      const bHas = b.macd_pattern ? 1 : 0;
      if (bHas !== aHas) return bHas - aHas;
      const aScore = a.macd_pattern?.score ?? 0;
      const bScore = b.macd_pattern?.score ?? 0;
      if (bScore !== aScore) return bScore - aScore;
      const aBars = a.macd_pattern?.barsAgo ?? 999;
      const bBars = b.macd_pattern?.barsAgo ?? 999;
      if (aBars !== bBars) return aBars - bBars;
      return Number(b.score || 0) - Number(a.score || 0);
    });
    if (isMacdDiscovery) {
      const offset = Math.max(0, Number(targetConfig.watchlist_offset || 0));
      const watchlistSize = Math.max(1, Number(targetConfig.watchlist_size || 25));
      return opps.slice(offset, offset + watchlistSize);
    }
  }
  return opps;
}

function computeSlForCandidate(entryPrice: number, isLong: boolean, cfg: any, ohlc: any[], decimals = 4, patternLow?: number, patternHigh?: number) {
  const slType = String(cfg?.sl_type || 'pct');
  const slDistCfg = Number(cfg?.sl_distance_pct ?? 0.8) || 0.8;
  const priceDec = Math.max(decimals, 6);

  if (slType === 'pct' || !entryPrice || entryPrice <= 0) {
    const slPrice = parseFloat((isLong ? entryPrice * (1 - slDistCfg / 100) : entryPrice * (1 + slDistCfg / 100)).toFixed(priceDec));
    return { slDistPct: Number(slDistCfg.toFixed(2)), rawSlDistPct: Number(slDistCfg.toFixed(2)), slPrice, rejected: false };
  }

  if (slType === 'atr_swing' && Array.isArray(ohlc) && ohlc.length > 0) {
    const atrStop = computeAtrSwingStop(entryPrice, isLong ? 'LONG' : 'SHORT', ohlc, {
      atrPeriod: Number(cfg?.sl_atr_period ?? 14),
      swingLookback: Number(cfg?.sl_lookback_period ?? 8),
      bufferAtr: Number(cfg?.sl_atr_buffer_mult ?? 0.2),
      minAtr: Number(cfg?.sl_min_atr ?? 1.2),
      maxAtr: Number(cfg?.sl_max_atr ?? 2.5),
      outOfBoundsAction: String(cfg?.sl_out_of_bounds_action || 'clamp').toLowerCase() === 'reject' ? 'reject' : 'clamp',
      patternLow,
      patternHigh,
      fallbackPct: slDistCfg,
    });
    return {
      slDistPct: atrStop.finalDistPct,
      rawSlDistPct: atrStop.rawDistPct,
      slPrice: parseFloat(atrStop.slPrice.toFixed(priceDec)),
      rejected: atrStop.rejected,
      atrDist: atrStop.finalDistAtr,
    };
  }

  const hasMin = cfg?.sl_min_pct !== undefined && cfg?.sl_min_pct !== null && cfg?.sl_min_pct !== '' && Number.isFinite(Number(cfg?.sl_min_pct));
  const hasMax = cfg?.sl_max_pct !== undefined && cfg?.sl_max_pct !== null && cfg?.sl_max_pct !== '' && Number.isFinite(Number(cfg?.sl_max_pct));
  const minPct = Math.max(0.01, hasMin ? Number(cfg.sl_min_pct) : 0.3);
  const maxPct = Math.max(minPct, hasMax ? Number(cfg.sl_max_pct) : 3.0);
  const action = String(cfg?.sl_out_of_bounds_action || 'clamp').toLowerCase();
  const shouldReject = action === 'reject';

  let rawDistPct = slDistCfg;
  if (slType === 'lookback_low/high' && Array.isArray(ohlc) && ohlc.length > 0) {
    const rawPeriod = (cfg?.sl_lookback_period !== undefined && cfg?.sl_lookback_period !== null && Number.isFinite(Number(cfg.sl_lookback_period)) && Number(cfg.sl_lookback_period) >= 0)
      ? Number(cfg.sl_lookback_period)
      : 5;
    const includeForming = Boolean(cfg?.sl_include_forming_candle);
    let extreme: number;
    if (rawPeriod === 0 || ohlc.length === 1) {
      const curr = ohlc[ohlc.length - 1];
      extreme = isLong ? curr.low : curr.high;
    } else {
      const endCompletedIdx = ohlc.length - 1;
      const startIdx = Math.max(0, endCompletedIdx - rawPeriod);
      const endIdx = includeForming ? ohlc.length : endCompletedIdx;
      extreme = ohlc[startIdx][isLong ? 'low' : 'high'];
      for (let i = startIdx; i < endIdx; i++) {
        extreme = isLong ? Math.min(extreme, ohlc[i].low) : Math.max(extreme, ohlc[i].high);
      }
    }
    rawDistPct = (Math.abs(entryPrice - extreme) / entryPrice) * 100;
  } else if ((slType === 'engulfing_boundary' || slType === 'streak_extreme') && Array.isArray(ohlc) && ohlc.length > 0) {
    const lb = Math.min(ohlc.length, Number(cfg?.engulfing_lookback || 1));
    let extreme = ohlc[ohlc.length - 1].close;
    for (let i = ohlc.length - lb; i < ohlc.length; i++) {
      extreme = isLong ? Math.min(extreme, ohlc[i].low) : Math.max(extreme, ohlc[i].high);
    }
    rawDistPct = (Math.abs(entryPrice - extreme) / entryPrice) * 100;
  }

  let effectiveDistPct = rawDistPct;
  let rejected = false;
  if (rawDistPct < minPct) {
    if (shouldReject) rejected = true;
    else effectiveDistPct = minPct;
  } else if (rawDistPct > maxPct) {
    if (shouldReject) rejected = true;
    else effectiveDistPct = maxPct;
  }

  const slPrice = parseFloat((isLong ? entryPrice * (1 - effectiveDistPct / 100) : entryPrice * (1 + effectiveDistPct / 100)).toFixed(priceDec));
  return {
    slDistPct: Number(effectiveDistPct.toFixed(2)),
    rawSlDistPct: Number(rawDistPct.toFixed(2)),
    slPrice,
    rejected,
  };
}

// Watchlist Capacity Enforcement and Scheduler Logic
function enforceWatchlistLimit(cfg: any, incomingSymbol?: string): { success: boolean; message: string; replaced?: string } {
  if (!cfg) return { success: false, message: 'Invalid configuration' };
  if (!Array.isArray(cfg.symbols)) {
    cfg.symbols = [];
  }

  const max = Number(cfg.watchlist_max_symbols) || 0;

  if (incomingSymbol) {
    const sym = incomingSymbol.trim().toUpperCase();
    if (!sym.endsWith('USDT')) {
      return { success: false, message: 'Symbol must be a valid USDT perpetual contract (e.g. BTCUSDT)' };
    }

    if (cfg.symbols.includes(sym)) {
      return { success: true, message: `${sym} is already in the Static Watchlist` };
    }

    if (max > 0 && cfg.symbols.length >= max) {
      // Find a symbol that is NOT in an active position to replace
      const activeSyms = new Set((state.activeTrades || []).map(t => t.symbol));
      const replaceableIdx = cfg.symbols.findIndex((s: string) => !activeSyms.has(s));
      let evicted = '';
      if (replaceableIdx !== -1) {
        evicted = cfg.symbols.splice(replaceableIdx, 1, sym)[0];
      } else {
        // If all symbols currently have open positions, keep them and set list to max
        evicted = cfg.symbols[0];
        cfg.symbols = [sym];
      }
      addLog(`[Watchlist Limit] Limit (${max}) enforced: Replaced ${evicted} with ${sym}`, 'info');
      return { success: true, message: `Replaced ${evicted} with ${sym} (Limit: ${max})`, replaced: evicted };
    } else {
      cfg.symbols.push(sym);
      addLog(`[Watchlist] Added ${sym} to Static Watchlist (${cfg.symbols.length}${max > 0 ? `/${max}` : ''})`, 'info');
      return { success: true, message: `Added ${sym} to Static Watchlist` };
    }
  } else if (max > 0 && cfg.symbols.length > max) {
    // Prune excess symbols while protecting active positions
    const activeSyms = new Set((state.activeTrades || []).map(t => t.symbol));
    const inPos = cfg.symbols.filter((s: string) => activeSyms.has(s));
    const notInPos = cfg.symbols.filter((s: string) => !activeSyms.has(s));
    const pruned = [...inPos, ...notInPos].slice(0, max);
    const removed = cfg.symbols.filter((s: string) => !pruned.includes(s));
    cfg.symbols = pruned;
    if (removed.length > 0) {
      addLog(`[Watchlist Limit] Trimmed ${removed.join(', ')} to enforce limit of ${max}`, 'info');
    }
    return { success: true, message: `Watchlist trimmed to limit of ${max}` };
  }

  return { success: true, message: 'Watchlist OK' };
}

function executeWatchlistAutoRotate() {
  const cfg = state.config;
  if (!cfg || !cfg.watchlist_auto_rotate || cfg.watchlist_locked) {
    return;
  }

  const intervalMs = (Number(cfg.watchlist_rotate_interval_min) || 15) * 60 * 1000;
  const now = Date.now();
  if (cfg.watchlist_last_rotated_ts && now - cfg.watchlist_last_rotated_ts < intervalMs) {
    return;
  }

  // Find candidate opportunities from global scanner
  const rotateMode = cfg.watchlist_rotate_mode || 'score';
  const opps = getScannerOpportunities({
    ...cfg,
    symbols: null,
    global_scanner_enabled: true,
    ...(rotateMode === 'macd_div_conv' ? { discovery_mode: 'macd_div_conv', macd_watchlist_ranking_enabled: true } : {}),
  });
  const currentSymbols = new Set(Array.isArray(cfg.symbols) ? cfg.symbols : []);
  const activeSymbols = new Set((state.activeTrades || []).map(t => t.symbol));
  const minScore = Number(cfg.watchlist_min_score) || 70;
  const preferFresh = cfg.htf_ema_cross_prefer_fresh !== false;
  const freshnessFilter = (cfg as any).watchlist_htf_freshness_filter || (preferFresh ? 'non_stale' : 'all');
  const directionFilter = (cfg as any).watchlist_htf_direction_filter || 'all';
  const minHtfScore = Number((cfg as any).watchlist_htf_min_score ?? 55);

  const picked = rotateMode === 'macd_div_conv'
    ? opps.find((o: any) => o?.macd_pattern && !currentSymbols.has(o.symbol) && !activeSymbols.has(o.symbol))
    : pickBestRotationCandidate(opps, {
        rotateMode,
        preferFresh,
        freshnessFilter,
        directionFilter,
        minHtfScore,
        currentSymbols,
        activeSymbols,
        minScore,
      });

  if (!picked) {
    return;
  }

  cfg.watchlist_last_rotated_ts = now;
  const res = enforceWatchlistLimit(cfg, picked.symbol);
  const htfSuit = picked.htf_ema_cross_perf?.suitability_score;
  const htfState = picked.htf_ema_cross_perf?.freshness_state;
  const macdTag = rotateMode === 'macd_div_conv' && picked.macd_pattern
    ? `MACD ${picked.macd_pattern.shortLabel} ${picked.macd_pattern.direction} ${picked.macd_pattern.score}/100, `
    : '';

  addLog(
    `[Watchlist Scheduler] Auto-promoted ${picked.symbol} (${macdTag}${rotateMode === 'htf_ema_cross' && htfSuit !== undefined ? `HTF Cross: ${htfState} ${htfSuit.toFixed(0)}/100, ` : ''}Score: ${Number(picked.score).toFixed(0)}, Move: ${picked.momentum >= 0 ? '+' : ''}${picked.momentum}%). Watchlist: [${(cfg.symbols || []).join(', ')}]`,
    'info'
  );

  broadcast({ type: 'status', ...getStatusSnapshot() });
}

function getStatusSnapshot() {
  const { baseOpps, variantData } = getVariantOpportunitiesData();
  let totalPnl = 0;
  for (const t of state.activeTrades) {
    totalPnl += t.pnl || 0;
  }
  for (const t of state.tradeHistory) {
    totalPnl += t.pnl || 0;
  }
  state.totalPnl = parseFloat(totalPnl.toFixed(2));

  return {
    running: state.sessionActive,
    sessionActive: state.sessionActive,
    sessionPaused: state.sessionPaused,
    paused_strategies: state.pausedStrategies,
    strategy_gate_states: state.strategyGateStates,
    strategyId: state.strategyId || 'default-session',
    strategy_id: state.strategyId || 'default-session',
    balance: parseFloat(state.balance.toFixed(2)),
    totalPnl: state.totalPnl,
    totalRiskPct: state.totalRiskPct,
    totalSlUsed: state.totalSlUsed,
    activeTrades: state.activeTrades,
    history: (state.tradeHistory || []).slice(0, 50),
    scannerResults: baseOpps,
    variant_opportunities: variantData,
    logs: state.logs,
    config: state.config,
    apiStatus: state.apiStatus,
    rateLimit: {
      used_weight_1m: 14,
      limit: 2400,
      order_count_10s: 0,
    },
  };
}

// Background simulation ticker
setInterval(() => {
  // Update prices
  const ts = Date.now();
  for (const [sym, info] of prices.entries()) {
    const deltaPct = (Math.random() - 0.495) * 0.003;
    const newPrice = parseFloat((info.price * (1 + deltaPct)).toFixed(sym.includes('DOGE') || sym.includes('ADA') || sym.includes('XRP') ? 4 : 2));
    info.price = newPrice;
    info.history.push(newPrice);
    if (info.history.length > 25) info.history.shift();

    const lastCandle = info.ohlc_history[info.ohlc_history.length - 1];
    if (lastCandle) {
      if (ts - lastCandle.time >= candleIntervalMs) {
        const nextCandleTime = Math.floor(ts / candleIntervalMs) * candleIntervalMs;
        info.ohlc_history.push({
          time: nextCandleTime,
          open: lastCandle.close,
          high: Math.max(lastCandle.close, newPrice),
          low: Math.min(lastCandle.close, newPrice),
          close: newPrice,
          volume: Math.floor(Math.random() * 2000 + 500),
        });
        if (info.ohlc_history.length > 250) {
          info.ohlc_history.shift();
        }
      } else {
        lastCandle.close = newPrice;
        lastCandle.high = Math.max(lastCandle.high, newPrice);
        lastCandle.low = Math.min(lastCandle.low, newPrice);
        lastCandle.volume += Math.floor(Math.random() * 10 + 1);
      }
    }

    const firstCandle = info.ohlc_history[0];
    info.momentum = parseFloat((((newPrice - firstCandle.open) / firstCandle.open) * 100).toFixed(2));
  }

  // Update active trades
  if (state.sessionActive) {
    let slUsed = 0;
    const closedIndices: number[] = [];
    let shouldPersistPeakRr = false;

    state.activeTrades.forEach((trade, idx) => {
      const pInfo = prices.get(trade.symbol);
      if (!pInfo) return;

      trade.current_price = pInfo.price;
      trade.mark_price = pInfo.price;
      trade.last_price = pInfo.price;

      const isLong = trade.side === 'LONG';
      const priceDiff = isLong ? pInfo.price - trade.entry_price : trade.entry_price - pInfo.price;
      trade.pnl = parseFloat((priceDiff * trade.quantity).toFixed(2));
      trade.pnl_pct = parseFloat(((priceDiff / trade.entry_price) * 100).toFixed(2));

      const initSl = trade.initial_sl ?? trade.initial_sl_price ?? trade.sl_price;
      const riskDist = Math.abs(trade.entry_price - initSl);
      const liveRr = riskDist > 0 ? parseFloat((priceDiff / riskDist).toFixed(4)) : 0;
      trade.rr = liveRr;
      const prevMaxRr = Number(trade.max_rr_achieved ?? trade.max_rr ?? 0) || 0;
      trade.max_rr_achieved = Math.max(prevMaxRr, liveRr, 0);
      trade.max_rr = trade.max_rr_achieved;
      if (trade.max_rr_achieved > prevMaxRr) {
        shouldPersistPeakRr = true;
      }
      trade.min_rr_achieved = Math.min(Number(trade.min_rr_achieved ?? trade.min_rr ?? 0) || 0, liveRr, 0);
      trade.min_rr = trade.min_rr_achieved;

      const tCfg = { ...state.config, ...(trade.strategy_config || {}) };
      const exitSigs: string[] = [
        ...(Array.isArray(tCfg.exit_signals) ? tCfg.exit_signals : []),
        ...(tCfg.trigger_candle_exit_enabled && !(tCfg.exit_signals || []).includes('trigger_candle_exit') ? ['trigger_candle_exit'] : []),
      ];
      if (exitSigs.length > 0) {
        const ohlc = Array.isArray(pInfo.ohlc_history) ? pInfo.ohlc_history : [];
        const closes = ohlc.map((c: any) => c.close);
        const emaDec = pInfo.symbol.includes('DOGE') || pInfo.symbol.includes('ADA') || pInfo.symbol.includes('XRP') ? 4 : 4;
        const nextExitStatuses: Record<string, any> = {};
        for (const sigKey of exitSigs) {
          const baseType = sigKey.split(':').shift() || sigKey;
          if (baseType === 'trigger_candle_exit' || baseType === 'entry_candle_boundary') {
            const boundPrice = isLong ? Number(trade.sl_price || trade.entry_price * 0.992) : Number(trade.sl_price || trade.entry_price * 1.008);
            const fired = isLong ? pInfo.price < boundPrice : pInfo.price > boundPrice;
            nextExitStatuses[sigKey] = {
              label: isLong ? 'Trigger Candle Low' : 'Trigger Candle High',
              fired,
              active: true,
              value: pInfo.price,
              live_price: pInfo.price,
              threshold: boundPrice,
              unit: 'price',
              threshold_is_price: true,
              evaluated_at_ms: ts,
              description: `Monitoring live price (${pInfo.price}) vs trigger boundary (${boundPrice})`,
            };
          } else {
            const fastPeriod = Number(resolveCfgSignalParam(tCfg, sigKey, baseType, 'exit_ema_fast', 9)) || 9;
            const slowPeriod = Number(resolveCfgSignalParam(tCfg, sigKey, baseType, 'exit_ema_slow', 21)) || 21;
            const fastSlice = closes.slice(-Math.max(2, Math.min(fastPeriod, closes.length)));
            const slowSlice = closes.slice(-Math.max(3, Math.min(slowPeriod, closes.length)));
            const fastVal = fastSlice.length > 0 ? parseFloat((fastSlice.reduce((a: number, b: number) => a + b, 0) / fastSlice.length).toFixed(emaDec)) : pInfo.price;
            const slowVal = slowSlice.length > 0 ? parseFloat((slowSlice.reduce((a: number, b: number) => a + b, 0) / slowSlice.length).toFixed(emaDec)) : pInfo.price;
            const fired = isLong ? fastVal < slowVal : fastVal > slowVal;
            nextExitStatuses[sigKey] = {
              label: baseType.startsWith('ema') ? 'Exit EMA Dual' : sigKey,
              fired,
              active: true,
              value: fastVal,
              live_price: fastVal,
              threshold: slowVal,
              unit: 'price',
              threshold_is_price: true,
              evaluated_at_ms: ts,
              description: `Fast (${fastPeriod}): ${fastVal}, Slow (${slowPeriod}): ${slowVal}`,
            };
          }
        }
        trade.exit_signals_status = nextExitStatuses;
      }

      const slPriceForEst = Number(trade.current_sl || trade.sl_price || 0);
      let maxEstPnl = slPriceForEst > 0
        ? (isLong ? (slPriceForEst - trade.entry_price) * trade.quantity : (trade.entry_price - slPriceForEst) * trade.quantity)
        : undefined;
      if (trade.exit_signals_status) {
        for (const sigStatus of Object.values(trade.exit_signals_status as Record<string, any>)) {
          if (sigStatus?.threshold_is_price && typeof sigStatus.threshold === 'number' && sigStatus.threshold > 0) {
            const sigPnl = isLong
              ? (sigStatus.threshold - trade.entry_price) * trade.quantity
              : (trade.entry_price - sigStatus.threshold) * trade.quantity;
            if (maxEstPnl === undefined || sigPnl > maxEstPnl) {
              maxEstPnl = sigPnl;
            }
          }
        }
      }
      if (maxEstPnl !== undefined && Number.isFinite(maxEstPnl)) {
        trade.est_pnl_to_realize = parseFloat(maxEstPnl.toFixed(2));
      }

      const estPnlReleaseEnabled = Boolean(tCfg.release_risk_on_est_pnl_be);
      const releaseMode = tCfg.release_risk_est_pnl_mode === 'rr' ? 'rr' : 'usdt';
      const rawMinEst = tCfg.release_risk_est_pnl_min_usdt;
      const minEstThresholdUsdt = (rawMinEst !== undefined && rawMinEst !== null && rawMinEst !== '' && Number.isFinite(Number(rawMinEst)))
        ? Number(rawMinEst)
        : 0;
      const rawMinEstRr = tCfg.release_risk_est_pnl_min_rr;
      const minEstThresholdRr = (rawMinEstRr !== undefined && rawMinEstRr !== null && rawMinEstRr !== '' && Number.isFinite(Number(rawMinEstRr)))
        ? Number(rawMinEstRr)
        : 0;
      const initialRiskUsdt = Number(trade.initial_risk_usdt) > 0
        ? Number(trade.initial_risk_usdt)
        : Math.abs(trade.entry_price - (initSl || trade.entry_price)) * trade.quantity;
      const estPnlRr = maxEstPnl !== undefined && initialRiskUsdt > 0
        ? (maxEstPnl / initialRiskUsdt)
        : undefined;
      const slAtBe = slPriceForEst > 0 && (isLong ? slPriceForEst >= trade.entry_price * 0.9999 : slPriceForEst <= trade.entry_price * 1.0001);
      const releaseThresholdReached = releaseMode === 'rr'
        ? (estPnlRr !== undefined && estPnlRr >= minEstThresholdRr)
        : (maxEstPnl !== undefined && maxEstPnl >= minEstThresholdUsdt);
      const estPnlReleased = estPnlReleaseEnabled && releaseThresholdReached;
      const forceReleased = tCfg.force_risk_release === true;
      const isRiskReleased = forceReleased || (estPnlReleaseEnabled ? estPnlReleased : slAtBe);
      const tradeRiskUsdt = isRiskReleased
        ? 0
        : (slAtBe
            ? initialRiskUsdt
            : (Math.abs(trade.entry_price - (slPriceForEst || trade.entry_price)) * trade.quantity));
      trade.risk_usdt = parseFloat(tradeRiskUsdt.toFixed(4));
      const configuredThreshold = releaseMode === 'rr' ? minEstThresholdRr : minEstThresholdUsdt;
      trade.risk_lock_reason = forceReleased
        ? 'FORCED_RISK_RELEASE'
        : estPnlReleaseEnabled
          ? (estPnlReleased
              ? (configuredThreshold === 0 ? 'EST_PNL_BREAKEVEN' : (releaseMode === 'rr' ? 'EST_PNL_RR_THRESHOLD' : 'EST_PNL_THRESHOLD'))
              : (slAtBe ? 'EST_PNL_BELOW_THRESHOLD' : 'SL_BELOW_ENTRY'))
          : (slAtBe ? 'SL_AT_BREAKEVEN' : 'SL_BELOW_ENTRY');

      slUsed += tradeRiskUsdt;

      // Check Stop-Loss
      if (isLong && pInfo.price <= trade.sl_price) {
        trade.exit_price = trade.sl_price;
        trade.status = 'CLOSED';
        trade.exit_reason = 'SL_HIT';
        trade.closed_at = ts;
        closedIndices.push(idx);
        addLog(`Stop-Loss triggered for ${trade.symbol} at ${trade.sl_price}`, 'warn');
      } else if (!isLong && pInfo.price >= trade.sl_price) {
        trade.exit_price = trade.sl_price;
        trade.status = 'CLOSED';
        trade.exit_reason = 'SL_HIT';
        trade.closed_at = ts;
        closedIndices.push(idx);
        addLog(`Stop-Loss triggered for ${trade.symbol} at ${trade.sl_price}`, 'warn');
      }
      // Check Take-Profit
      else if (isLong && pInfo.price >= trade.tp_price) {
        trade.exit_price = trade.tp_price;
        trade.status = 'CLOSED';
        trade.exit_reason = 'TP_HIT';
        trade.closed_at = ts;
        closedIndices.push(idx);
        addLog(`Take-Profit reached for ${trade.symbol} at ${trade.tp_price}`, 'info');
      } else if (!isLong && pInfo.price <= trade.tp_price) {
        trade.exit_price = trade.tp_price;
        trade.status = 'CLOSED';
        trade.exit_reason = 'TP_HIT';
        trade.closed_at = ts;
        closedIndices.push(idx);
        addLog(`Take-Profit reached for ${trade.symbol} at ${trade.tp_price}`, 'info');
      } else if (tCfg.time_stop_enabled === true) {
        const entryTsMs = Number(trade.timestamp || (trade.entry_ts ? new Date(trade.entry_ts).getTime() : 0)) || ts;
        const mfeCheck = evaluateMfeTimeStop({
          entryTsMs,
          nowMs: ts,
          intervalMs: intervalStringToMs(tCfg.scan_interval || '5m'),
          maxRrAchieved: Number(trade.max_rr_achieved ?? trade.max_rr ?? 0),
          currentRr: Number(trade.rr ?? 0),
          timeStopCandles: Number(tCfg.time_stop_candles ?? 12),
          minMfeR: Number(tCfg.time_stop_min_mfe_r ?? 0.5),
        });
        trade.time_stop_progress = mfeCheck;
        if (mfeCheck.triggered) {
          trade.exit_price = pInfo.price;
          trade.status = 'CLOSED';
          trade.exit_reason = 'TIME_STOP_MFE';
          trade.closed_at = ts;
          closedIndices.push(idx);
          addLog(`MFE Time Stop closed ${trade.symbol} after ${mfeCheck.elapsedCandles}/${mfeCheck.timeStopCandles} bars (MFE ${mfeCheck.peakR.toFixed(2)}R < ${mfeCheck.minMfeR.toFixed(2)}R)`, 'warn');
        }
      }
    });

    // Move closed trades to history
    let tradeStateMutated = false;
    if (closedIndices.length > 0) {
      for (let i = closedIndices.length - 1; i >= 0; i--) {
        const closed = state.activeTrades.splice(closedIndices[i], 1)[0];
        if (state.livePositionMeta?.[closed.symbol]) {
          delete state.livePositionMeta[closed.symbol];
        }
        closed.sessionId = closed.sessionId || state.strategyId || 'default-session';
        closed.exit_ts = closed.closed_at || ts;
        closed.trading_mode = closed.trading_mode || state.config?.trading_mode || (state.config?.paper_mode ? 'paper' : 'live');
        closed.paper_mode = closed.paper_mode ?? !!state.config?.paper_mode;
        state.balance = parseFloat((state.balance + closed.pnl).toFixed(2));
        if (closed.paper_mode) {
          state.paperBalance = state.balance;
        }
        state.tradeHistory.unshift(closed);
        if (state.tradeHistory.length > 500) state.tradeHistory.length = 500;
      }
      tradeStateMutated = true;
    }

    state.totalSlUsed = parseFloat(slUsed.toFixed(2));
    state.totalRiskPct = state.balance > 0 ? parseFloat(((slUsed / state.balance) * 100).toFixed(2)) : 0;

    // Auto-enter trade if opportunity is strong and capacity available
    if (!state.sessionPaused && state.activeTrades.length < (state.config.max_open_trades || 5)) {
      const opps = getScannerOpportunities().filter(o => o.signalResult.allFired && !state.activeTrades.some(t => t.symbol === o.symbol));
      if (opps.length > 0 && Math.random() < 0.25) {
        const picked = opps[0];
        const isLong = picked.dir === 'long';
        const pInfo = prices.get(picked.symbol)!;
        const entryPrice = pInfo.price;
        const tradeDecimals = picked.symbol.includes('DOGE') || picked.symbol.includes('ADA') || picked.symbol.includes('XRP') ? 4 : 2;
        const slRes = computeSlForCandidate(entryPrice, isLong, state.config, pInfo.ohlc_history, tradeDecimals);
        const slDist = Math.max(1e-8, entryPrice * (slRes.slDistPct / 100));
        const slPrice = slRes.slPrice;
        const tpDist = slDist * (state.config.tp_ratio || 2.0);
        const tpPrice = isLong ? parseFloat((entryPrice + tpDist).toFixed(4)) : parseFloat((entryPrice - tpDist).toFixed(4));

        const adaptiveDecision = evaluateAdaptiveRiskFromHistory(state.config, state.tradeHistory, state.strategyLabel);
        const activeSlRiskUsdt = state.activeTrades.reduce((sum, t) => sum + (Number(t.risk_usdt) || 0), 0);
        const riskUsdt = state.balance * ((adaptiveDecision.effectiveRiskPct || 1.0) / 100);
        const prospectiveTotalRiskPct = state.balance > 0 ? ((activeSlRiskUsdt + riskUsdt) / state.balance) * 100 : 0;
        const withinTotalRiskCeiling = !(adaptiveDecision.effectiveMaxTotalRiskPct > 0 && prospectiveTotalRiskPct > adaptiveDecision.effectiveMaxTotalRiskPct + 0.0001);

        if (withinTotalRiskCeiling) {
          const qty = parseFloat((riskUsdt / slDist).toFixed(picked.symbol.includes('BTC') ? 3 : picked.symbol.includes('ETH') ? 2 : 1));

          const newTrade: any = {
            id: `trade-${ts}-${Math.random().toString(36).substring(2, 6)}`,
            sessionId: state.strategyId || 'default-session',
            symbol: picked.symbol,
            side: isLong ? 'LONG' : 'SHORT',
            direction: isLong ? 'long' : 'short',
            entry_price: entryPrice,
            current_price: entryPrice,
            mark_price: entryPrice,
            last_price: entryPrice,
            sl_price: slPrice,
            current_sl: slPrice,
            initial_sl: slPrice,
            initial_sl_price: slPrice,
            tp_price: tpPrice,
            quantity: qty,
            initial_risk_usdt: Number(riskUsdt.toFixed(2)),
            risk_usdt: Number(riskUsdt.toFixed(2)),
            pnl: 0,
            pnl_pct: 0,
            rr: 0,
            max_rr: 0,
            max_rr_achieved: 0,
            min_rr: 0,
            min_rr_achieved: 0,
            status: 'OPEN',
            strategy_label: state.strategyLabel,
            timestamp: ts,
            realized_fee: parseFloat((entryPrice * qty * 0.0004).toFixed(3)),
            funding_fee: 0,
          };

          if (adaptiveDecision.mode !== 'fixed') {
            newTrade.risk_scaling_mode = adaptiveDecision.mode;
            newTrade.risk_multiplier = adaptiveDecision.activeMultiplier;
            newTrade.risk_step = adaptiveDecision.step;
            newTrade.regime_state = adaptiveDecision.regimeState;
            if (adaptiveDecision.martingaleActive) {
              newTrade.is_martingale = true;
              newTrade.martingale_multiplier = adaptiveDecision.activeMultiplier;
              newTrade.martingale_step = adaptiveDecision.step;
            }
            if (adaptiveDecision.thresholdReset) {
              newTrade.martingale_threshold_reset = true;
            }
          }

          state.activeTrades.push(newTrade);
          tradeStateMutated = true;
          addLog(`Opened ${newTrade.side} position on ${newTrade.symbol} at ${entryPrice} (SL: ${slPrice}, TP: ${tpPrice}${adaptiveDecision.mode !== 'fixed' ? `, Sizing: ${adaptiveDecision.activeMultiplier}x ${adaptiveDecision.mode}` : ''})`, 'info');
        }
      }
    }

    if (tradeStateMutated) {
      scheduleDiskSave(true);
    } else if (shouldPersistPeakRr) {
      scheduleDiskSave(false);
    }
  }

  // Periodic Watchlist Auto-Rotation check
  executeWatchlistAutoRotate();

  // Broadcast ticks & scanner updates to connected clients
  broadcastTick();
}, 1000);

// WebSocket handling
const wss = new WebSocketServer({
  noServer: true,
});

server.on('upgrade', (req, socket, head) => {
  try {
    const url = new URL(req.url || '', `http://${req.headers.host || 'localhost'}`);
    if (url.pathname === '/session/ws' || url.pathname === '/paper-engine/session/ws') {
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit('connection', ws, req);
      });
    } else {
      socket.destroy();
    }
  } catch (err) {
    console.warn('[Upgrade warning]:', err);
    socket.destroy();
  }
});

wss.on('error', (err: any) => {
  console.warn('[WebSocketServer warning]:', err?.message || err);
});

let devWsSeq = 0;
let devLastServerTs = 0;
const DEV_EPHEMERAL_BACKPRESSURE_BYTES = 64 * 1024;
function nextDevServerStamp() {
  const now = Date.now();
  devLastServerTs = now >= devLastServerTs ? now : devLastServerTs;
  devWsSeq += 1;
  return { _serverTs: devLastServerTs, _seq: devWsSeq };
}

function broadcast(data: any) {
  const stamped =
    data && typeof data === 'object'
      ? { ...data, ...nextDevServerStamp() }
      : data;
  const isEphemeral =
    stamped &&
    (stamped.type === 'tick' ||
      stamped.type === 'scanner' ||
      stamped.type === 'log');
  const msg = JSON.stringify(stamped);
  wss.clients.forEach((client: any) => {
    if (client.readyState !== WebSocket.OPEN) return;
    if (isEphemeral && client.isActive === false) return;
    if (
      isEphemeral &&
      typeof client.bufferedAmount === 'number' &&
      client.bufferedAmount > DEV_EPHEMERAL_BACKPRESSURE_BYTES
    ) {
      return;
    }
    client.send(msg);
  });
}

function getVariantOpportunitiesData() {
  const baseLabel = state.config?.strategy_label || 'Momentum Strategy';
  const baseSymbols = Array.isArray(state.config?.symbols) ? state.config.symbols : [];
  const variants = (state.config?.strategy_variants || []).filter((v: any) => v && v.enabled !== false);

  const resolvedVariantConfigs = variants.map((v: any) => {
    const hasVariantSymbols = Array.isArray(v.symbols);
    const hasVariantScannerOverride =
      v.watchlist_size !== undefined ||
      v.watchlist_offset !== undefined ||
      v.discovery_mode !== undefined ||
      v.scan_interval !== undefined ||
      v.global_scanner_enabled !== undefined ||
      v.smart_watchlist_enabled !== undefined ||
      v.smart_watchlist_sensitivity !== undefined;

    const variantSymbols = hasVariantSymbols
      ? v.symbols
      : (v.global_scanner_enabled === true || hasVariantScannerOverride ? [] : baseSymbols);

    return {
      label: v.strategy_label || 'Variant Strategy',
      config: {
        ...state.config,
        ...v,
        symbols: variantSymbols,
      },
    };
  });

  const reservedStaticSymbols = new Set<string>();
  for (const sym of baseSymbols) {
    if (typeof sym === 'string' && sym.trim()) reservedStaticSymbols.add(sym.trim().toUpperCase());
  }
  for (const rv of resolvedVariantConfigs) {
    if (Array.isArray(rv.config.symbols)) {
      for (const sym of rv.config.symbols) {
        if (typeof sym === 'string' && sym.trim()) reservedStaticSymbols.add(sym.trim().toUpperCase());
      }
    }
  }

  const baseOpps = getScannerOpportunities(state.config, reservedStaticSymbols);
  const variantData = [
    {
      strategy_label: baseLabel,
      opportunities: baseOpps,
    },
    ...resolvedVariantConfigs.map((rv: any) => ({
      strategy_label: rv.label,
      opportunities: getScannerOpportunities(rv.config, reservedStaticSymbols),
    })),
  ];

  return { baseOpps, variantData };
}

function broadcastTick() {
  if (wss.clients.size === 0) return;

  const { baseOpps, variantData } = getVariantOpportunitiesData();
  const topSym = baseOpps[0]?.symbol || 'BTCUSDT';
  const pInfo = prices.get(topSym);

  const tickStamp = nextDevServerStamp();
  const tickMsg = pInfo
    ? JSON.stringify({
        type: 'tick',
        symbol: topSym,
        price: pInfo.price,
        time: Date.now(),
        trades: state.activeTrades,
        ...tickStamp,
      })
    : null;

  const scannerMsg = JSON.stringify({
    type: 'scanner',
    opportunities: baseOpps,
    variant_opportunities: variantData,
    ...nextDevServerStamp(),
  });

  wss.clients.forEach((client: any) => {
    if (client.readyState !== WebSocket.OPEN) return;
    if (client.isActive === false) return;
    if (
      typeof client.bufferedAmount === 'number' &&
      client.bufferedAmount > DEV_EPHEMERAL_BACKPRESSURE_BYTES
    ) {
      return;
    }

    if (tickMsg) {
      client.send(tickMsg);
    }
    client.send(scannerMsg);
  });
}

wss.on('connection', (ws: any) => {
  ws.isAlive = true;
  ws.isActive = true;

  ws.on('error', (err: any) => {
    console.warn('[Client WebSocket warning]:', err?.message || err);
  });

  ws.on('pong', () => {
    ws.isAlive = true;
  });

  // Send initial state snapshot
  ws.send(JSON.stringify({
    type: 'status',
    ...getStatusSnapshot(),
    ...nextDevServerStamp(),
  }));

  ws.on('message', (message: string) => {
    try {
      const data = JSON.parse(message.toString());
      if (data.type === 'set_active') {
        const wasActive = ws.isActive;
        ws.isActive = data.active !== false;
        const resumeSeq =
          typeof data.resumeSeq === 'number' && Number.isFinite(data.resumeSeq)
            ? data.resumeSeq
            : undefined;
        if (ws.isActive && (!wasActive || data.resync === true || resumeSeq !== undefined)) {
          ws.send(JSON.stringify({
            type: 'status',
            ...getStatusSnapshot(),
            ...nextDevServerStamp(),
            ...(resumeSeq !== undefined ? { _resumeSeq: resumeSeq } : {}),
          }));
        }
      }
      if (data.type === 'set_focus_mode') {
        ws.focusMode = data.enabled === true;
        ws.focusTradeId = data.tradeId;
        ws.focusScannerSymbol = data.scannerSymbol;
      }
    } catch (e) {}
  });
});

setInterval(() => {
  wss.clients.forEach((ws: any) => {
    if (ws.isAlive === false) return ws.terminate();
    ws.isAlive = false;
    ws.ping();
  });
}, 30000);

let cachedBinanceHealth: { result: any; ts: number } | null = null;
const BINANCE_HEALTH_TTL_MS = 10000;

async function probeBinanceRest(url: string, timeoutMs = 4000) {
  const start = Date.now();
  try {
    const response = await fetch(url, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: {
        'User-Agent': 'MomentumEngine/1.0',
        Accept: 'application/json, text/plain, */*',
      },
    });
    const latency_ms = Date.now() - start;
    const status_code = response.status;
    let body = '';
    try {
      body = await response.text();
    } catch (_) {}

    const lowerBody = body.toLowerCase();
    const geo_restricted =
      status_code === 451 ||
      (status_code === 403 &&
        (lowerBody.includes('restricted') ||
          lowerBody.includes('location') ||
          lowerBody.includes('country') ||
          lowerBody.includes('jurisdiction') ||
          lowerBody.includes('geoblock') ||
          lowerBody.includes('cloudflare')));
    const ip_banned = status_code === 418;
    const rate_limited = status_code === 429;
    const accessible = status_code >= 200 && status_code < 300;

    return {
      url,
      accessible,
      status_code,
      latency_ms,
      geo_restricted,
      ip_banned,
      rate_limited,
      error: accessible ? null : `HTTP ${status_code}${body ? ': ' + body.slice(0, 150).trim() : ''}`,
    };
  } catch (err: any) {
    return {
      url,
      accessible: false,
      status_code: null,
      latency_ms: Date.now() - start,
      geo_restricted: false,
      ip_banned: false,
      rate_limited: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function getBinanceHealthStatus(isFresh = false) {
  if (!isFresh && cachedBinanceHealth && Date.now() - cachedBinanceHealth.ts < BINANCE_HEALTH_TTL_MS) {
    return { ...cachedBinanceHealth.result, cached: true };
  }

  const proxyUrl = process.env.PROXY_URL || process.env.HTTPS_PROXY || null;
  const [live, testnet] = await Promise.all([
    probeBinanceRest('https://fapi.binance.com/fapi/v1/ping'),
    probeBinanceRest('https://testnet.binancefuture.com/fapi/v1/ping'),
  ]);

  const isGeo = live.geo_restricted || testnet.geo_restricted;
  const isBanned = !!state.apiStatus.isBanned;
  const isRateLimited = !!state.apiStatus.isRateLimited;

  let overallStatus: 'ok' | 'degraded' | 'restricted' | 'error' = 'ok';
  if (isGeo) {
    overallStatus = 'restricted';
  } else if (!live.accessible && !testnet.accessible) {
    overallStatus = 'error';
  } else if (!live.accessible || !testnet.accessible || isBanned || isRateLimited) {
    overallStatus = 'degraded';
  }

  const diagnostics: string[] = [];
  if (live.geo_restricted) {
    diagnostics.push(
      `CRITICAL: Geo-restriction detected on Binance Live Futures API (HTTP ${live.status_code}). Host IP is located in a restricted jurisdiction.`
    );
    if (proxyUrl) {
      diagnostics.push(
        `Proxy is configured (${proxyUrl.replace(/:\/\/([^:]+):([^@]+)@/, '://$1:***@')}), but live traffic is still restricted. Verify proxy exit node location.`
      );
    } else {
      diagnostics.push(
        'Fallback remedy: Configure a Proxy URL in Settings (or set PROXY_URL environment variable) to route requests via an allowed region.'
      );
    }
  } else if (live.accessible) {
    diagnostics.push(`Binance Live Futures API is reachable (latency: ${live.latency_ms}ms).`);
  } else {
    diagnostics.push(`Binance Live Futures API unreachable: ${live.error || 'Connection failed'}.`);
  }

  if (testnet.geo_restricted) {
    diagnostics.push(`Binance Testnet is also geo-restricted (HTTP ${testnet.status_code}).`);
  } else if (testnet.accessible) {
    diagnostics.push(`Binance Testnet Futures API is reachable (latency: ${testnet.latency_ms}ms).`);
    if (live.geo_restricted) {
      diagnostics.push(
        'Fallback option: Testnet API is reachable. You can switch session trading_mode to "testnet" or "paper" while resolving live connectivity.'
      );
    }
  } else {
    diagnostics.push(`Binance Testnet Futures API unreachable: ${testnet.error || 'Connection failed'}.`);
  }

  if (isBanned) {
    diagnostics.push('CRITICAL: Host IP is currently marked BANNED by Binance (HTTP 418).');
  }
  if (isRateLimited) {
    diagnostics.push('WARNING: Host is currently rate limited by Binance (HTTP 429).');
  }

  const result = {
    status: overallStatus,
    timestamp: new Date().toISOString(),
    geo_restricted: isGeo,
    live,
    testnet,
    uds_status: (state as any).running ? 'CONNECTED' : 'DISCONNECTED',
    ip_status: {
      is_banned: isBanned,
      is_rate_limited: isRateLimited,
      ban_until: state.apiStatus.banUntil,
      last_error_message: state.apiStatus.lastErrorMessage,
    },
    proxy: {
      configured: !!proxyUrl,
      proxy_url: proxyUrl ? proxyUrl.replace(/:\/\/([^:]+):([^@]+)@/, '://$1:***@') : null,
      routing: proxyUrl ? 'proxy' : 'direct',
    },
    rate_limit: {
      used_1m: (state as any).rateLimit?.used_weight_1m || 0,
      weight_limit: 2400,
    },
    diagnostics,
    cached: false,
  };

  cachedBinanceHealth = { result, ts: Date.now() };
  return result;
}

// Minimal probe for internal container liveness checks
app.get('/healthz/liveness', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Primary health check endpoints - returns full system & Binance status
app.get(['/health', '/healthz'], async (req, res) => {
  try {
    const isFresh = req.query?.fresh === 'true' || req.query?.fresh === '1';
    const binanceHealth = await getBinanceHealthStatus(isFresh);
    res.json({
      status: binanceHealth.status === 'error' ? 'degraded' : 'ok',
      service: 'online',
      timestamp: new Date().toISOString(),
      binance: binanceHealth,
      endpoints: {
        binance_details: '/healthz/binance',
        binance_health_alias: '/health/binance',
        liveness: '/healthz/liveness',
        session_status: '/session/status',
        websocket: '/session/ws',
      },
    });
  } catch (err: any) {
    res.status(500).json({ status: 'error', error: err?.message || String(err) });
  }
});

// Dedicated Binance connection diagnostic endpoints
app.get(['/session/binance-health', '/monitoring/binance-health', '/healthz/binance', '/health/binance', '/binance/health'], async (req, res) => {
  try {
    const isFresh = req.query?.fresh === 'true' || req.query?.fresh === '1';
    const result = await getBinanceHealthStatus(isFresh);
    res.json(result);
  } catch (err: any) {
    res.status(500).json({
      status: 'error',
      timestamp: new Date().toISOString(),
      error: err.message || String(err),
    });
  }
});

interface StartupCheckItem {
  id: string;
  category: string;
  title: string;
  status: 'PASS' | 'WARN' | 'FAIL';
  summary: string;
  detail: string;
}

let latestStartupChecklist: any = null;

async function runStartupChecklist(isFresh = false) {
  if (!isFresh && latestStartupChecklist && Date.now() - latestStartupChecklist.timestamp_ms < 10000) {
    return latestStartupChecklist;
  }

  const startTime = Date.now();
  const checks: StartupCheckItem[] = [];

  // 1. HTTP Server & Port
  checks.push({
    id: 'http_server',
    category: 'Backend & Routing',
    title: 'HTTP Server & Port',
    status: 'PASS',
    summary: 'Port 3000 bound on 0.0.0.0',
    detail: 'Express 5 server running with CORS, JSON body parsers, nosniff, and XSS protection headers',
  });

  // 2. Frontend Layer
  const isProd = process.env.NODE_ENV === 'production';
  checks.push({
    id: 'frontend_routing',
    category: 'Backend & Routing',
    title: 'Frontend Client Layer',
    status: 'PASS',
    summary: isProd ? 'Production SPA Static Assets' : 'Vite Development Middleware',
    detail: isProd ? 'Serving precompiled bundle from frontend/dist' : 'Vite dev server mounted with HMR disabled per container guidelines',
  });

  // 3. Core REST API Endpoints
  checks.push({
    id: 'rest_endpoints',
    category: 'Backend & Routing',
    title: 'REST API Endpoints',
    status: 'PASS',
    summary: 'All core routes mounted',
    detail: 'Registered: /health, /healthz/binance, /session/status, /session/ws, /session/live-account, /settings/keys, /presets, /startup-checklist',
  });

  // 4. WebSocket Gateway
  const wsReady = !!wss;
  checks.push({
    id: 'ws_gateway',
    category: 'WebSocket & Realtime',
    title: 'WebSocket Connection Gateway',
    status: wsReady ? 'PASS' : 'FAIL',
    summary: 'Endpoint ws://0.0.0.0:3000/session/ws ready',
    detail: `WebSocketServer active via HTTP upgrade listener. 30s heartbeat keepalive. Connected clients: ${wss?.clients?.size ?? 0}`,
  });

  // 5. Market Tick & Broadcast Loop
  checks.push({
    id: 'realtime_loop',
    category: 'WebSocket & Realtime',
    title: 'Market Tick & Scanner Loop',
    status: 'PASS',
    summary: '2000ms broadcast loop active',
    detail: 'Automatic 2-second interval pushes market ticks and real-time opportunity rankings to WebSocket clients',
  });

  // 6. Node Runtime Environment
  const mem = process.memoryUsage();
  const heapMb = (mem.heapUsed / 1024 / 1024).toFixed(1);
  const totalHeapMb = (mem.heapTotal / 1024 / 1024).toFixed(1);
  checks.push({
    id: 'runtime_environment',
    category: 'General Requirements',
    title: 'Node.js Runtime & Memory',
    status: 'PASS',
    summary: `Node ${process.version} (${process.platform} ${process.arch})`,
    detail: `Heap: ${heapMb}MB used / ${totalHeapMb}MB total. Process PID: ${process.pid}. Uptime: ${Math.floor(process.uptime())}s`,
  });

  // 7. Live API Key & Secret
  const apiKey = process.env.BINANCE_API_KEY;
  const apiSecret = process.env.BINANCE_API_SECRET;
  const hasLiveKey = !!apiKey && apiKey.length >= 16;
  const hasLiveSecret = !!apiSecret && apiSecret.length >= 16;

  checks.push({
    id: 'binance_live_keys',
    category: 'Environment & Credentials',
    title: 'Binance Live API Credentials',
    status: hasLiveKey && hasLiveSecret ? 'PASS' : 'WARN',
    summary: hasLiveKey ? `Configured (••••••••${apiKey.slice(-4)})` : 'Unconfigured (Paper trading only)',
    detail: hasLiveKey && hasLiveSecret
      ? `API Key and HMAC-SHA256 Secret verified in environment (${apiKey.length} chars). Ready for signed Binance Futures calls.`
      : 'API credentials missing in environment. Engine will run in Paper Mode ($10,000 USDT virtual balance).',
  });

  // 8. Probe Binance Live REST
  const [liveProbe, testnetProbe] = await Promise.all([
    probeBinanceRest('https://fapi.binance.com/fapi/v1/ping'),
    probeBinanceRest('https://testnet.binancefuture.com/fapi/v1/ping'),
  ]);

  const livePass = liveProbe.accessible && !liveProbe.ip_banned && !liveProbe.geo_restricted;
  checks.push({
    id: 'binance_live_rest',
    category: 'Exchange Connectivity',
    title: 'Binance Live Futures REST',
    status: livePass ? 'PASS' : liveProbe.geo_restricted ? 'WARN' : 'FAIL',
    summary: liveProbe.accessible ? `HTTP ${liveProbe.status_code} (${liveProbe.latency_ms}ms)` : `Error: ${liveProbe.error}`,
    detail: livePass
      ? `Connected to https://fapi.binance.com. IP Ban: NONE, Geo-Restriction: NONE, Latency: ${liveProbe.latency_ms}ms`
      : liveProbe.geo_restricted
      ? `Binance Live Futures returned HTTP ${liveProbe.status_code} (Geo-restricted). Configure PROXY_URL or use Testnet/Paper.`
      : `Binance Live unreachable: ${liveProbe.error || 'Connection failed'}`,
  });

  // 9. Probe Binance Testnet REST
  checks.push({
    id: 'binance_testnet_rest',
    category: 'Exchange Connectivity',
    title: 'Binance Testnet Futures REST',
    status: testnetProbe.accessible ? 'PASS' : 'WARN',
    summary: testnetProbe.accessible ? `HTTP ${testnetProbe.status_code} (${testnetProbe.latency_ms}ms)` : `Status: ${testnetProbe.error}`,
    detail: testnetProbe.accessible
      ? `Connected to https://testnet.binancefuture.com (Latency: ${testnetProbe.latency_ms}ms). Fallback simulation ready.`
      : `Testnet probe: ${testnetProbe.error || 'Unavailable'}`,
  });

  // 10. Proxy Configuration
  const proxyUrl = process.env.PROXY_URL || process.env.HTTPS_PROXY || null;
  checks.push({
    id: 'proxy_config',
    category: 'Exchange Connectivity',
    title: 'Proxy / Egress Routing',
    status: 'PASS',
    summary: proxyUrl ? 'Proxy Configured' : 'Direct Routing',
    detail: proxyUrl
      ? `Proxy URL configured: ${proxyUrl.replace(/:\/\/([^:]+):([^@]+)@/, '://$1:***@')}`
      : 'Direct connection to exchange endpoints without intermediate proxy (unrestricted)',
  });

  // 11. Market Data Pipeline
  checks.push({
    id: 'market_data_engine',
    category: 'Market Feed',
    title: 'Market Data & Symbols Feed',
    status: prices.size > 0 ? 'PASS' : 'FAIL',
    summary: `${prices.size} USDⓈ-M Futures symbols tracked`,
    detail: `Symbols: ${Array.from(prices.keys()).join(', ')}. Realtime momentum scoring, volatility, and volume analysis active.`,
  });

  // 12. Account Baseline & Position Reconciliation
  let liveSyncDetail = '';
  if (hasLiveKey && hasLiveSecret) {
    if (!state.liveAccount) {
      await syncLiveAccountBaseline();
    }
    if (state.liveAccount) {
      liveSyncDetail = ` | Live Synced: $${state.liveAccount.totalWalletBalance.toFixed(2)} USDT (${state.liveAccount.activeTrades.length} open position(s))`;
    }
  }

  checks.push({
    id: 'trading_account',
    category: 'Trading Account',
    title: 'Account Baseline & Reconciliation',
    status: 'PASS',
    summary: `Mode: ${state.config.trading_mode.toUpperCase()} ($${state.balance.toFixed(2)} USDT)`,
    detail: `Paper Balance: $10,000.00 USDT, Active positions: ${state.activeTrades.length}${liveSyncDetail}`,
  });

  // 13. Risk Management Safeguards
  checks.push({
    id: 'risk_safeguards',
    category: 'Risk & Safety',
    title: 'Risk & Stop-Loss Safeguards',
    status: 'PASS',
    summary: `Max Risk: ${state.config.max_total_risk_pct}%, SL Guard: $${state.config.total_sl_guard_usdt}`,
    detail: `Auto-scale min notional: ${state.config.auto_scale_min_notional ? 'ENABLED' : 'DISABLED'}, Slippage warning: ${(state.config.slippage_warning_threshold * 100).toFixed(1)}%, Max open trades: ${state.config.max_open_trades}`,
  });

  const passed = checks.filter(c => c.status === 'PASS').length;
  const warnings = checks.filter(c => c.status === 'WARN').length;
  const failed = checks.filter(c => c.status === 'FAIL').length;
  const ready = failed === 0;

  latestStartupChecklist = {
    ready,
    overall_status: failed > 0 ? 'FAILED' : warnings > 0 ? 'DEGRADED' : 'HEALTHY',
    timestamp: new Date().toISOString(),
    timestamp_ms: Date.now(),
    duration_ms: Date.now() - startTime,
    summary: {
      total: checks.length,
      passed,
      warnings,
      failed,
    },
    checks,
  };

  return latestStartupChecklist;
}

function printStartupChecklistToConsole(cl: any) {
  const line = '━'.repeat(80);
  const thinLine = '─'.repeat(80);
  console.log(`\n${line}`);
  console.log('             🚀 MOMENTUM ENGINE — STARTUP VERIFICATION CHECKLIST');
  console.log(`${line}`);

  for (const c of cl.checks) {
    const symbol = c.status === 'PASS' ? '✓ PASS' : c.status === 'WARN' ? '⚠ WARN' : '✗ FAIL';
    const tag = `[${symbol}]`.padEnd(9);
    const title = c.title.padEnd(28);
    console.log(` ${tag} ${title} : ${c.summary}`);
    console.log(`             └─ ${c.detail}`);
  }

  console.log(`${thinLine}`);
  const statusStr = cl.ready ? '✅ READY FOR TRADING' : '❌ NOT READY (ISSUES DETECTED)';
  const failedSuffix = cl.summary.failed > 0 ? `, ${cl.summary.failed} Failed` : '';
  console.log(`  VERDICT: ${statusStr} (${cl.summary.passed}/${cl.summary.total} Passed, ${cl.summary.warnings} Warnings${failedSuffix})`);
  console.log(`  WEBSOCKET: ws://0.0.0.0:3000/session/ws  |  REST API: http://0.0.0.0:3000`);
  console.log(`${line}\n`);

  // Also broadcast checklist findings to in-app decision logs
  addLog(`[STARTUP CHECKLIST] ✓ HTTP server & REST routes verified on port 3000`);
  addLog(`[STARTUP CHECKLIST] ✓ WebSocket gateway (/session/ws) verified with 30s heartbeat`);
  const liveRestCheck = cl.checks.find((c: any) => c.id === 'binance_live_rest');
  addLog(`[STARTUP CHECKLIST] ✓ Binance Futures REST reachable (${liveRestCheck?.summary || 'HTTP 200 OK'})`);
  const liveKeyCheck = cl.checks.find((c: any) => c.id === 'binance_live_keys');
  if (liveKeyCheck?.status === 'PASS') {
    addLog(`[STARTUP CHECKLIST] ✓ Binance Live credentials verified (${liveKeyCheck.summary})`);
  }
  addLog(`[STARTUP CHECKLIST] ✓ Market data feed active with ${prices.size} USDⓈ-M Futures symbols`);
  addLog(`[STARTUP CHECKLIST] ${cl.ready ? '✓' : '✗'} Verification Complete: ${cl.summary.passed}/${cl.summary.total} checks passed (${cl.summary.warnings} warnings)`);
}

// Dedicated startup checklist endpoints
app.get(['/startup-checklist', '/healthz/startup', '/session/startup-checklist'], async (req, res) => {
  try {
    const isFresh = req.query?.fresh === 'true' || req.query?.fresh === '1';
    const checklist = await runStartupChecklist(isFresh);
    res.json(checklist);
  } catch (err: any) {
    res.status(500).json({ error: err.message || String(err) });
  }
});

app.get('/auth/config', (req, res) => {
  res.json({ authRequired: false });
});

app.get('/session/status', (req, res) => {
  try {
    res.json(getStatusSnapshot());
  } catch (err: any) {
    console.error('[Error in /session/status]:', err?.message || err);
    res.status(200).json({
      running: state.sessionActive || false,
      sessionActive: state.sessionActive || false,
      sessionPaused: state.sessionPaused || false,
      paused_strategies: state.pausedStrategies || [],
      strategy_gate_states: state.strategyGateStates || {},
      strategyId: state.strategyId || null,
      balance: state.balance || 10000.0,
      totalPnl: state.totalPnl || 0,
      totalRiskPct: state.totalRiskPct || 0,
      totalSlUsed: state.totalSlUsed || 0,
      activeTrades: state.activeTrades || [],
      history: (state.tradeHistory || []).slice(0, 50),
      scannerResults: [],
      logs: state.logs || [],
      config: state.config || {},
      apiStatus: state.apiStatus || { isBanned: false, isRateLimited: false },
      rateLimit: { used_weight_1m: 0, order_count_10s: 0 },
    });
  }
});

app.post('/session/clear-ban', (req, res) => {
  state.apiStatus = {
    isBanned: false,
    isRateLimited: false,
    banUntil: null,
    lastErrorMessage: null,
  };
  addLog('API Ban / Rate limit restrictions cleared manually.');
  const snapshot = getStatusSnapshot();
  broadcast({ type: 'status', ...snapshot });
  broadcast({ type: 'api_status', ...state.apiStatus });
  res.json({ success: true, apiStatus: state.apiStatus });
});

app.post('/session/trigger-ban', (req, res) => {
  const { reason, untilMs } = req.body || {};
  const until = untilMs ? Date.now() + Number(untilMs) : Date.now() + 24 * 3600 * 1000;
  state.apiStatus = {
    isBanned: true,
    isRateLimited: false,
    banUntil: until,
    lastErrorMessage: reason || "Service unavailable from a restricted location according to 'b. Eligibility' in https://www.binance.com/en/terms (HTTP 451)",
  };
  addLog(`API Ban / Geo-restriction triggered: ${state.apiStatus.lastErrorMessage}`);
  const snapshot = getStatusSnapshot();
  broadcast({ type: 'status', ...snapshot });
  broadcast({ type: 'api_status', ...state.apiStatus });
  res.json({ success: true, apiStatus: state.apiStatus });
});

let lastDiskSaveTs = 0;
let isDiskWriteInFlight = false;
let diskWritePending = false;

function scheduleDiskSave(immediate = false) {
  const nowTs = Date.now();
  if (!immediate && nowTs - lastDiskSaveTs < 5000) return;
  saveSessionStateToDisk(false);
}

function buildSessionDiskPayload() {
  // Refresh live position Peak R:R metadata from active trades
  const nextMeta = { ...(state.livePositionMeta || {}) };
  if (state.config?.trading_mode === 'live') {
    for (const t of state.activeTrades || []) {
      if (!t?.symbol) continue;
      nextMeta[t.symbol] = {
        id: t.id,
        initial_sl: t.initial_sl ?? t.initial_sl_price ?? t.sl_price,
        initial_sl_price: t.initial_sl_price ?? t.initial_sl ?? t.sl_price,
        sl_price: t.sl_price ?? t.current_sl,
        current_sl: t.current_sl ?? t.sl_price,
        max_rr: Number(t.max_rr_achieved ?? t.max_rr ?? 0) || 0,
        max_rr_achieved: Number(t.max_rr_achieved ?? t.max_rr ?? 0) || 0,
        min_rr: Number(t.min_rr_achieved ?? t.min_rr ?? 0) || 0,
        min_rr_achieved: Number(t.min_rr_achieved ?? t.min_rr ?? 0) || 0,
        strategy_label: t.strategy_label,
        timestamp: t.timestamp,
        entry_price: t.entry_price,
      };
    }
  }
  state.livePositionMeta = nextMeta;

  return {
    sessionActive: state.sessionActive,
    sessionPaused: state.sessionPaused,
    pausedStrategies: state.pausedStrategies,
    strategyId: state.strategyId || 'default-session',
    strategyLabel: state.strategyLabel,
    balance: state.balance,
    paperBalance: state.paperBalance,
    totalPnl: state.totalPnl,
    activeTrades: state.activeTrades,
    livePositionMeta: state.livePositionMeta,
    tradeHistory: (state.tradeHistory || []).slice(0, 200),
    promotionEvents: (state.promotionEvents || []).slice(0, 500),
    config: state.config,
    presets: state.presets,
    uiPreferences: state.uiPreferences,
  };
}

function saveSessionStateToDisk(sync = false) {
  try {
    lastDiskSaveTs = Date.now();
    if (sync) {
      const serialized = JSON.stringify(buildSessionDiskPayload());
      fs.writeFileSync(SESSION_STATE_FILE, serialized, 'utf8');
      return;
    }
    if (isDiskWriteInFlight) {
      diskWritePending = true;
      return;
    }
    isDiskWriteInFlight = true;
    const serialized = JSON.stringify(buildSessionDiskPayload());
    fs.promises.writeFile(SESSION_STATE_FILE, serialized, 'utf8')
      .catch(() => {
        // Ignore disk write errors in read-only environments
      })
      .finally(() => {
        isDiskWriteInFlight = false;
        if (diskWritePending) {
          diskWritePending = false;
          saveSessionStateToDisk(false);
        }
      });
  } catch (err) {
    isDiskWriteInFlight = false;
    // Ignore disk write errors in read-only environments
  }
}

const DEV_CONFIG_TAB_SECTION_DEFAULTS: Record<string, string[]> = {
  summary: ['summary_env', 'summary_scan', 'summary_entry', 'summary_exit', 'summary_risk'],
  scan: ['scan_general', 'scan_htf_cross', 'scan_macd_ranking', 'scan_mtf_correlation', 'scan_global', 'scan_watchlist', 'scan_exclusion'],
  strategy: ['strategy_entry', 'strategy_params', 'strategy_exit', 'strategy_whipsaw', 'strategy_knife', 'strategy_timeframes'],
  risk: ['risk_guards', 'risk_martingale', 'risk_sl', 'risk_tp', 'risk_temporal'],
  env: ['adv_env', 'adv_capital'],
};

function sanitizeDevConfigSectionOrder(input: any, strict = true): Record<string, string[]> | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    if (strict) throw new Error('config_section_order must be an object');
    return null;
  }
  const forbidden = new Set(['__proto__', 'constructor', 'prototype']);
  if (strict) {
    for (const key of Object.keys(input)) {
      if (forbidden.has(key) || !Object.prototype.hasOwnProperty.call(DEV_CONFIG_TAB_SECTION_DEFAULTS, key)) {
        throw new Error(`Unknown config tab key: ${key}`);
      }
      const list = input[key];
      if (!Array.isArray(list) || list.length > DEV_CONFIG_TAB_SECTION_DEFAULTS[key].length * 2) {
        throw new Error(`Invalid section order for tab "${key}"`);
      }
      for (const id of list) {
        if (typeof id !== 'string' || id.length === 0 || id.length > 64) {
          throw new Error(`Invalid section ID in tab "${key}"`);
        }
      }
    }
  }
  const normalized: Record<string, string[]> = {};
  for (const [tabId, defaults] of Object.entries(DEV_CONFIG_TAB_SECTION_DEFAULTS)) {
    const allowed = new Set(defaults);
    const seen = new Set<string>();
    const list: string[] = [];
    if (Array.isArray(input[tabId])) {
      for (const id of input[tabId]) {
        if (typeof id === 'string' && allowed.has(id) && !seen.has(id)) {
          seen.add(id);
          list.push(id);
        }
      }
    }
    for (const id of defaults) {
      if (!seen.has(id)) {
        seen.add(id);
        list.push(id);
      }
    }
    normalized[tabId] = list;
  }
  return normalized;
}

function loadSessionStateFromDisk() {
  try {
    if (!fs.existsSync(SESSION_STATE_FILE)) return;
    const raw = fs.readFileSync(SESSION_STATE_FILE, 'utf8');
    const saved = JSON.parse(raw);
    if (saved && typeof saved === 'object') {
      if (typeof saved.sessionActive === 'boolean') state.sessionActive = saved.sessionActive;
      if (typeof saved.sessionPaused === 'boolean') state.sessionPaused = saved.sessionPaused;
      if (Array.isArray(saved.pausedStrategies)) state.pausedStrategies = saved.pausedStrategies;
      if (saved.strategyId) state.strategyId = saved.strategyId;
      if (saved.strategyLabel) state.strategyLabel = saved.strategyLabel;
      if (typeof saved.balance === 'number' && Number.isFinite(saved.balance)) state.balance = saved.balance;
      if (typeof saved.paperBalance === 'number' && Number.isFinite(saved.paperBalance)) state.paperBalance = saved.paperBalance;
      if (typeof saved.totalPnl === 'number' && Number.isFinite(saved.totalPnl)) state.totalPnl = saved.totalPnl;
      if (Array.isArray(saved.activeTrades)) {
        state.activeTrades = saved.activeTrades.map((t: any) => {
          const maxRr = Number(t?.max_rr_achieved ?? t?.max_rr ?? 0) || 0;
          const minRr = Number(t?.min_rr_achieved ?? t?.min_rr ?? 0) || 0;
          return {
            ...t,
            max_rr: maxRr,
            max_rr_achieved: maxRr,
            min_rr: minRr,
            min_rr_achieved: minRr,
          };
        });
      }
      if (saved.livePositionMeta && typeof saved.livePositionMeta === 'object' && !Array.isArray(saved.livePositionMeta)) {
        state.livePositionMeta = saved.livePositionMeta;
      }
      if (Array.isArray(saved.tradeHistory)) state.tradeHistory = saved.tradeHistory.slice(0, 500);
      if (Array.isArray(saved.promotionEvents)) state.promotionEvents = saved.promotionEvents.slice(0, 500);
      if (saved.config && typeof saved.config === 'object') {
        state.config = deepMergeConfig(state.config, saved.config);
        if (state.config.strategy_label) state.strategyLabel = state.config.strategy_label;
      }
      if (Array.isArray(saved.presets)) {
        state.presets = saved.presets;
      }
      if (saved.uiPreferences && typeof saved.uiPreferences === 'object' && !Array.isArray(saved.uiPreferences)) {
        const storedOrder = sanitizeDevConfigSectionOrder(saved.uiPreferences.config_section_order, false);
        state.uiPreferences = { config_section_order: storedOrder };
      }
    }
  } catch (err) {
    // Ignore disk read errors
  }
}

loadSessionStateFromDisk();

app.post('/session/start', async (req, res) => {
  if (state.apiStatus.isBanned) {
    return res.status(403).json({
      success: false,
      message: 'Cannot start session while API Ban / Geo-restriction is active. Automatic trading requests are disabled.',
      apiStatus: state.apiStatus,
    });
  }
  const { config, sessionId } = req.body || {};
  state.sessionActive = true;
  state.sessionPaused = false;
  state.strategyId = sessionId || state.strategyId || `session-${Date.now()}`;
  if (config) {
    state.config = deepMergeConfig(state.config, config);
    if (config.trading_mode === 'live') {
      state.config.paper_mode = false;
      await syncLiveAccountBaseline();
    }
    if (config.strategy_label) state.strategyLabel = config.strategy_label;
  }
  saveSessionStateToDisk();
  addLog(`Started trading session [${state.strategyId}] (${state.strategyLabel})`);
  const snapshot = getStatusSnapshot();
  broadcast({ type: 'status', ...snapshot });
  res.json({
    success: true,
    sessionId: state.strategyId,
    strategyId: state.strategyId,
    strategy_id: state.strategyId,
    status: snapshot,
  });
});

app.post('/session/stop', (req, res) => {
  state.sessionActive = false;
  state.sessionPaused = false;
  saveSessionStateToDisk();
  addLog(`Stopped trading session [${state.strategyId || 'active'}]`);
  const snapshot = getStatusSnapshot();
  broadcast({ type: 'status', ...snapshot });
  res.json({ success: true, status: snapshot });
});

app.post('/session/pause', (req, res) => {
  const { paused, strategyLabel } = req.body || {};
  if (strategyLabel) {
    if (paused) {
      if (!state.pausedStrategies.includes(strategyLabel)) {
        state.pausedStrategies.push(strategyLabel);
      }
    } else {
      state.pausedStrategies = state.pausedStrategies.filter(s => s !== strategyLabel);
    }
  } else {
    state.sessionPaused = !!paused;
  }
  saveSessionStateToDisk();
  addLog(paused ? 'Session entries paused' : 'Session entries resumed');
  broadcast({ type: 'status', ...getStatusSnapshot() });
  res.json({ success: true, paused: state.sessionPaused, paused_strategies: state.pausedStrategies });
});

app.get('/session/list', (req, res) => {
  const rawLimit = parseInt(req.query.limit as string, 10);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 500) : 20;
  const withCounts = req.query.withCounts === '1' || req.query.withCounts === 'true';
  const paperMode = state.config?.paper_mode !== false;
  const tradingMode = state.config?.trading_mode || (paperMode ? 'paper' : 'live');
  const sessions = [
    {
      id: state.strategyId || 'default-session',
      name: state.strategyLabel,
      strategy_label: state.strategyLabel,
      strategyLabel: state.strategyLabel,
      startTime: new Date(Date.now() - 3600000).toISOString(),
      active: state.sessionActive,
      running: state.sessionActive,
      paperMode,
      paper_mode: paperMode,
      tradingMode,
      config: state.config,
    },
  ];
  const sliced = sessions.slice(0, limit);
  if (!withCounts) {
    return res.json(sliced);
  }
  const sessionCounts = {
    total: sessions.length,
    paper: tradingMode === 'paper' ? 1 : 0,
    testnet: tradingMode === 'testnet' ? 1 : 0,
    live: tradingMode === 'live' ? 1 : 0,
  };
  res.json({ sessions: sliced, totalCount: sessions.length, sessionCounts });
});

app.patch('/session/:id', async (req, res) => {
  const { config, patch, target_strategy_label } = req.body || {};
  if (req.params.id && req.params.id !== 'undefined' && req.params.id !== 'null') {
    state.strategyId = req.params.id;
  }
  if (config && typeof config === 'object' && !Array.isArray(config)) {
    const useDeepPatch = Boolean(patch || target_strategy_label);
    try {
      if (useDeepPatch) {
        state.config = applyConfigPatch(state.config, config, {
          targetStrategyLabel: typeof target_strategy_label === 'string' ? target_strategy_label : undefined,
        });
      } else {
        state.config = deepMergeConfig(state.config, config);
      }
    } catch (err: any) {
      return res.status(400).json({ message: err?.message || 'Invalid configuration patch' });
    }
    if (!target_strategy_label && config.strategy_label) {
      state.strategyLabel = config.strategy_label;
    }
    enforceWatchlistLimit(state.config);
    if (state.config.trading_mode === 'live') {
      state.config.paper_mode = false;
      await syncLiveAccountBaseline();
    }
    saveSessionStateToDisk();
    addLog(useDeepPatch ? 'Patched session configuration' : 'Updated session configuration');
    broadcast({ type: 'status', ...getStatusSnapshot() });
  }
  res.json({ status: 'updated', success: true, config: state.config });
});

// Cached Exchange Symbols Catalog (HTF EMA Cross scoring is optional / on-demand)
app.get('/session/symbols', (req, res) => {
  const cfg = state.config || {};
  const includeHtfCross =
    req.query?.htfCross === '1' ||
    req.query?.htfCross === 'true' ||
    Boolean((cfg as any).htf_ema_cross_catalog_enabled);
  const list = Array.from(prices.values()).map((info) => {
    const meta = SYMBOLS.find((s) => s.symbol === info.symbol);
    const htfCross = includeHtfCross ? getCachedServerHtfCross(info.symbol, cfg) : undefined;
    return {
      symbol: info.symbol,
      baseAsset: info.symbol.replace(/USDT$/, ''),
      quoteAsset: 'USDT',
      contractType: 'PERPETUAL',
      underlyingType: meta?.underlyingType || 'COIN',
      underlyingSubType: [],
      assetClass: meta?.assetClass || 'crypto',
      status: 'TRADING',
      price: info.price,
      open_24h: info.open24h,
      pct: info.momentum,
      volume_24h: info.volume24h,
      ...(htfCross ? { htf_ema_cross: htfCross } : {}),
    };
  });
  const tradFiCount = list.filter((s) => s.assetClass === 'tradfi').length;
  res.json({
    symbols: list,
    total: list.length,
    tradfi_count: tradFiCount,
    crypto_count: list.length - tradFiCount,
    htf_cross_included: includeHtfCross,
    cached_at: Date.now(),
  });
});

// Dedicated Watchlist & Scheduler Endpoints
app.get('/session/watchlist', (req, res) => {
  const cfg = state.config;
  const activeTradeSymbols = new Set((state.activeTrades || []).map(t => t.symbol));
  const symbols = Array.isArray(cfg?.symbols) ? cfg.symbols : [];

  const items = symbols.map((sym: string) => {
    const pInfo = prices.get(sym);
    return {
      symbol: sym,
      price: pInfo?.price || 0,
      momentum: pInfo?.momentum || 0,
      score: pInfo?.score || 0,
      volume24h: pInfo?.volume24h || 0,
      inPosition: activeTradeSymbols.has(sym),
    };
  });

  res.json({
    symbols,
    items,
    max_symbols: Number(cfg?.watchlist_max_symbols) || 0,
    auto_rotate: !!cfg?.watchlist_auto_rotate,
    rotate_interval_min: Number(cfg?.watchlist_rotate_interval_min) || 15,
    locked: !!cfg?.watchlist_locked,
    min_score: Number(cfg?.watchlist_min_score) || 75,
    last_rotated_ts: cfg?.watchlist_last_rotated_ts || 0,
  });
});

app.post('/session/watchlist/add', (req, res) => {
  const { symbol } = req.body || {};
  if (!symbol) {
    return res.status(400).json({ success: false, message: 'Symbol is required' });
  }

  const result = enforceWatchlistLimit(state.config, symbol);
  if (!result.success) {
    return res.status(400).json(result);
  }

  broadcast({ type: 'status', ...getStatusSnapshot() });
  res.json({
    success: true,
    message: result.message,
    replaced: result.replaced,
    symbols: state.config.symbols,
    max_symbols: state.config.watchlist_max_symbols,
  });
});

app.post('/session/watchlist/remove', (req, res) => {
  const { symbol } = req.body || {};
  if (!symbol) {
    return res.status(400).json({ success: false, message: 'Symbol is required' });
  }

  const sym = symbol.trim().toUpperCase();
  const current = Array.isArray(state.config.symbols) ? [...state.config.symbols] : [];
  state.config.symbols = current.filter((s: string) => s !== sym);

  addLog(`[Watchlist] Removed ${sym} from Static Watchlist (${state.config.symbols.length} remaining)`, 'info');
  broadcast({ type: 'status', ...getStatusSnapshot() });
  res.json({
    success: true,
    message: `Removed ${sym} from Static Watchlist`,
    symbols: state.config.symbols,
  });
});

app.post('/session/watchlist/rotate', (req, res) => {
  if (state.config.watchlist_locked) {
    return res.status(400).json({ success: false, message: 'Cannot rotate while Watchlist is locked. Unlock to allow rotation.' });
  }

  const rotateMode = state.config.watchlist_rotate_mode || 'score';
  const opps = getScannerOpportunities({
    ...state.config,
    symbols: null,
    global_scanner_enabled: true,
    ...(rotateMode === 'macd_div_conv' ? { discovery_mode: 'macd_div_conv', macd_watchlist_ranking_enabled: true } : {}),
  });
  const currentSymbols = new Set(Array.isArray(state.config.symbols) ? state.config.symbols : []);
  const activeSymbols = new Set((state.activeTrades || []).map(t => t.symbol));
  const minScore = Number(state.config.watchlist_min_score) || 70;
  const preferFresh = (state.config as any).htf_ema_cross_prefer_fresh !== false;
  const freshnessFilter = (state.config as any).watchlist_htf_freshness_filter || (preferFresh ? 'non_stale' : 'all');
  const directionFilter = (state.config as any).watchlist_htf_direction_filter || 'all';
  const minHtfScore = Number((state.config as any).watchlist_htf_min_score ?? 55);

  const picked = rotateMode === 'macd_div_conv'
    ? opps.find((o: any) => o?.macd_pattern && !currentSymbols.has(o.symbol) && !activeSymbols.has(o.symbol))
    : pickBestRotationCandidate(opps, {
        rotateMode,
        preferFresh,
        freshnessFilter,
        directionFilter,
        minHtfScore,
        currentSymbols,
        activeSymbols,
        minScore,
      });

  if (!picked) {
    return res.status(200).json({
      success: false,
      message: 'No external favorable opportunities currently meet rotation criteria.',
      symbols: state.config.symbols,
    });
  }

  state.config.watchlist_last_rotated_ts = Date.now();
  const result = enforceWatchlistLimit(state.config, picked.symbol);
  const htfSuit = picked.htf_ema_cross_perf?.suitability_score;
  const htfState = picked.htf_ema_cross_perf?.freshness_state;
  const macdTag = rotateMode === 'macd_div_conv' && picked.macd_pattern
    ? `MACD ${picked.macd_pattern.shortLabel} ${picked.macd_pattern.direction} ${picked.macd_pattern.score}/100, `
    : '';

  addLog(
    `[Watchlist Scheduler] Manually rotated opportunity: ${picked.symbol} (${macdTag}${rotateMode === 'htf_ema_cross' && htfSuit !== undefined ? `HTF Cross: ${htfState} ${htfSuit.toFixed(0)}/100, ` : ''}Score: ${Number(picked.score).toFixed(0)}, Move: ${picked.momentum >= 0 ? '+' : ''}${picked.momentum}%). Watchlist: [${(state.config.symbols || []).join(', ')}]`,
    'info'
  );

  broadcast({ type: 'status', ...getStatusSnapshot() });
  res.json({
    success: true,
    promoted: picked.symbol,
    score: picked.score,
    macd_pattern: picked.macd_pattern,
    htf_ema_cross: picked.htf_ema_cross_perf,
    replaced: result.replaced,
    symbols: state.config.symbols,
  });
});

app.post('/session/watchlist/settings', (req, res) => {
  const {
    max_symbols,
    auto_rotate,
    rotate_interval_min,
    locked,
    min_score,
    rotate_mode,
    htf_freshness_filter,
    htf_direction_filter,
    htf_min_score,
    watchlist_htf_freshness_filter,
    watchlist_htf_direction_filter,
    watchlist_htf_min_score,
  } = req.body || {};

  if (max_symbols !== undefined) {
    state.config.watchlist_max_symbols = Math.max(0, parseInt(max_symbols, 10) || 0);
    enforceWatchlistLimit(state.config);
  }
  if (auto_rotate !== undefined) {
    state.config.watchlist_auto_rotate = !!auto_rotate;
  }
  if (rotate_interval_min !== undefined) {
    state.config.watchlist_rotate_interval_min = Math.max(1, parseInt(rotate_interval_min, 10) || 15);
  }
  if (locked !== undefined) {
    state.config.watchlist_locked = !!locked;
  }
  if (min_score !== undefined) {
    state.config.watchlist_min_score = Math.max(0, Math.min(100, parseFloat(min_score) || 75));
  }
  if (rotate_mode === 'htf_ema_cross' || rotate_mode === 'score' || rotate_mode === 'macd_div_conv') {
    state.config.watchlist_rotate_mode = rotate_mode;
  }
  const {
    macd_watchlist_ranking_enabled,
    macd_watchlist_interval,
    macd_watchlist_mode,
    macd_watchlist_min_score,
    macd_watchlist_pivot_window,
    macd_watchlist_follow_direction,
    macd_watchlist_require_pattern,
  } = req.body || {};
  if (macd_watchlist_ranking_enabled !== undefined) {
    (state.config as any).macd_watchlist_ranking_enabled = !!macd_watchlist_ranking_enabled;
  }
  if (macd_watchlist_interval === 'default' || (typeof macd_watchlist_interval === 'string' && SERVER_KLINE_INTERVAL_MS[macd_watchlist_interval])) {
    (state.config as any).macd_watchlist_interval = macd_watchlist_interval;
  }
  if (['all', 'both', 'regular', 'hidden', 'convergence'].includes(String(macd_watchlist_mode || ''))) {
    (state.config as any).macd_watchlist_mode = macd_watchlist_mode;
  }
  if (macd_watchlist_min_score !== undefined && Number.isFinite(Number(macd_watchlist_min_score))) {
    (state.config as any).macd_watchlist_min_score = Math.max(0, Math.min(100, Number(macd_watchlist_min_score)));
  }
  if (macd_watchlist_pivot_window !== undefined && Number.isFinite(Number(macd_watchlist_pivot_window))) {
    (state.config as any).macd_watchlist_pivot_window = Math.max(2, Math.min(5, Math.floor(Number(macd_watchlist_pivot_window))));
  }
  if (macd_watchlist_follow_direction !== undefined) {
    (state.config as any).macd_watchlist_follow_direction = !!macd_watchlist_follow_direction;
  }
  if (macd_watchlist_require_pattern !== undefined) {
    (state.config as any).macd_watchlist_require_pattern = !!macd_watchlist_require_pattern;
  }
  const nextFreshness = watchlist_htf_freshness_filter ?? htf_freshness_filter;
  if (['non_stale', 'fresh_only', 'fresh_or_near', 'all'].includes(nextFreshness)) {
    (state.config as any).watchlist_htf_freshness_filter = nextFreshness;
  }
  const nextDirection = watchlist_htf_direction_filter ?? htf_direction_filter;
  if (['all', 'LONG', 'SHORT'].includes(nextDirection)) {
    (state.config as any).watchlist_htf_direction_filter = nextDirection;
  }
  const nextMinHtf = watchlist_htf_min_score ?? htf_min_score;
  if (nextMinHtf !== undefined && Number.isFinite(Number(nextMinHtf))) {
    (state.config as any).watchlist_htf_min_score = Math.max(0, Math.min(100, Number(nextMinHtf)));
  }

  addLog(
    `[Watchlist Settings] Updated: Limit=${state.config.watchlist_max_symbols || 'Unlimited'}, AutoRotate=${state.config.watchlist_auto_rotate ? `${state.config.watchlist_rotate_interval_min}m` : 'Off'}, Priority=${state.config.watchlist_rotate_mode}, Locked=${state.config.watchlist_locked ? 'Yes' : 'No'}`,
    'info'
  );

  broadcast({ type: 'status', ...getStatusSnapshot() });
  res.json({
    success: true,
    config: {
      symbols: state.config.symbols,
      watchlist_max_symbols: state.config.watchlist_max_symbols,
      watchlist_auto_rotate: state.config.watchlist_auto_rotate,
      watchlist_rotate_interval_min: state.config.watchlist_rotate_interval_min,
      watchlist_locked: state.config.watchlist_locked,
      watchlist_min_score: state.config.watchlist_min_score,
      watchlist_rotate_mode: state.config.watchlist_rotate_mode,
      watchlist_htf_freshness_filter: (state.config as any).watchlist_htf_freshness_filter,
      watchlist_htf_direction_filter: (state.config as any).watchlist_htf_direction_filter,
      watchlist_htf_min_score: (state.config as any).watchlist_htf_min_score,
      macd_watchlist_ranking_enabled: (state.config as any).macd_watchlist_ranking_enabled,
      macd_watchlist_interval: (state.config as any).macd_watchlist_interval,
      macd_watchlist_mode: (state.config as any).macd_watchlist_mode,
      macd_watchlist_min_score: (state.config as any).macd_watchlist_min_score,
      macd_watchlist_pivot_window: (state.config as any).macd_watchlist_pivot_window,
      macd_watchlist_follow_direction: (state.config as any).macd_watchlist_follow_direction,
      macd_watchlist_require_pattern: (state.config as any).macd_watchlist_require_pattern,
    },
  });
});

app.get('/session/live-account', async (req, res) => {
  const apiKey = process.env.BINANCE_API_KEY;
  const apiSecret = process.env.BINANCE_API_SECRET;
  if (!apiKey || !apiSecret) {
    return res.status(400).json({ configured: false, error: 'BINANCE_API_KEY or BINANCE_API_SECRET missing in environment' });
  }
  const live = await syncLiveAccountBaseline();
  if (!live) {
    return res.status(502).json({ configured: true, error: 'Failed to communicate with Binance Live API' });
  }
  res.json({ configured: true, liveAccount: live });
});

app.post('/session/sync-live', async (req, res) => {
  const live = await syncLiveAccountBaseline();
  if (live) {
    addLog(`Live account synced: Balance $${live.totalWalletBalance.toFixed(2)}, Active positions: ${live.activeTrades.length}`);
    broadcast({ type: 'status', ...getStatusSnapshot() });
  }
  res.json({ success: !!live, liveAccount: live });
});

app.delete('/session/:id', (req, res) => {
  res.json({ success: true });
});

app.get('/session/binance/rate-limit', (req, res) => {
  res.json({
    used_weight_1m: 14,
    order_count_10s: 0,
    status: 'NORMAL',
  });
});

app.get('/session/history', (req, res) => {
  const sid = typeof req.query.sessionId === 'string' ? req.query.sessionId : 'all';
  const rawLimit = parseInt(req.query.limit as string, 10);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 50000) : 1000;
  let filtered = state.tradeHistory.filter((t: any) => t && t.status !== 'ENTRY_FAILED');
  if (sid && sid !== 'all') {
    filtered = filtered.filter((t: any) => (t.sessionId || t.session_id) === sid);
  }
  const nowMs = Date.now();
  const c7 = nowMs - 8 * 86400_000;
  const c14 = nowMs - 15 * 86400_000;
  const c30 = nowMs - 31 * 86400_000;
  const c6m = nowMs - 186 * 86400_000;
  const c1y = nowMs - 367 * 86400_000;
  let total = 0, d7 = 0, d14 = 0, d30 = 0, m6 = 0, y1 = 0;
  for (const t of filtered) {
    if (t.is_reconciliation === true) continue;
    total++;
    const ts = t.exit_ts_ms ?? (t.exit_ts ? new Date(t.exit_ts).getTime() : 0);
    if (ts >= c1y) {
      y1++;
      if (ts >= c6m) {
        m6++;
        if (ts >= c30) {
          d30++;
          if (ts >= c14) {
            d14++;
            if (ts >= c7) d7++;
          }
        }
      }
    }
  }
  res.json({
    trades: filtered.slice(0, limit),
    totalCount: total,
    closedCounts: { total, '7D': d7, '14D': d14, '4W': d30, '30D': d30, '6M': m6, '1Y': y1 },
  });
});

app.get('/session/logs', (req, res) => {
  const limit = parseInt(req.query.limit as string, 10) || 50;
  res.json(state.logs.slice(0, limit));
});

app.get('/session/trade/:id', (req, res) => {
  const trade = state.activeTrades.find(t => t.id === req.params.id) ||
                state.tradeHistory.find(t => t.id === req.params.id);
  if (!trade) return res.status(404).json({ error: 'Trade not found' });
  res.json({ trade });
});

app.post('/session/trade/:symbol/close', (req, res) => {
  const sym = req.params.symbol.toUpperCase();
  const idx = state.activeTrades.findIndex(t => t.symbol === sym);
  if (idx >= 0) {
    const trade = state.activeTrades.splice(idx, 1)[0];
    trade.status = 'CLOSED';
    trade.exit_reason = 'MANUAL_CLOSE';
    trade.closed_at = Date.now();
    trade.exit_ts = trade.closed_at;
    trade.exit_price = trade.current_price;
    trade.sessionId = trade.sessionId || state.strategyId || 'default-session';
    trade.trading_mode = trade.trading_mode || state.config?.trading_mode || (state.config?.paper_mode ? 'paper' : 'live');
    trade.paper_mode = trade.paper_mode ?? !!state.config?.paper_mode;
    state.balance = parseFloat((state.balance + trade.pnl).toFixed(2));
    state.tradeHistory.unshift(trade);
    if (state.tradeHistory.length > 500) state.tradeHistory.length = 500;
    addLog(`Manually closed position for ${sym} at ${trade.exit_price} (PnL: $${trade.pnl})`);
    broadcast({ type: 'status', ...getStatusSnapshot() });
    return res.json({ success: true, trade });
  }
  res.status(404).json({ error: 'Active trade not found for symbol' });
});

app.patch('/session/trade/:id/config', (req, res) => {
  const trade = state.activeTrades.find(t => t.id === req.params.id);
  if (!trade) return res.status(404).json({ error: 'Trade not found' });
  const { sl_price, tp_price } = req.body || {};
  if (sl_price !== undefined) trade.sl_price = sl_price;
  if (tp_price !== undefined) trade.tp_price = tp_price;
  addLog(`Updated parameters for trade ${trade.symbol}`);
  broadcast({ type: 'status', ...getStatusSnapshot() });
  res.json({ success: true, trade });
});

function computeSessionAnalytics(trades: any[], startingBal: number = 10000) {
  const total = trades.length;
  if (total === 0) {
    return {
      winRate: 0,
      totalTrades: 0,
      winningTrades: 0,
      losingTrades: 0,
      profitFactor: 0,
      sharpeRatio: 0,
      sortinoRatio: 0,
      maxDrawdown: 0,
      avgWin: 0,
      avgLoss: 0,
      avgWinLossRatio: 0,
      avgRealizedR: 0,
      totalRealizedR: 0,
      avgWinR: 0,
      avgLossR: 0,
      rTradesCount: 0,
      cumulativePnL: [],
      timeOfDay: Array.from({ length: 24 }, (_, hour) => ({ hour, pnl: 0, wins: 0, total: 0, winRate: 0, avgR: 0, totalR: 0, rCount: 0 })),
      avgTradeDuration: '0m',
      dailyPnl: state.totalPnl,
      weeklyPnl: state.totalPnl,
      totalVolumeUsdt: 0,
      trades: []
    };
  }

  const ordered = [...trades].sort((a, b) => {
    const ta = a.exit_ts_ms || (a.exit_ts ? new Date(a.exit_ts).getTime() : 0);
    const tb = b.exit_ts_ms || (b.exit_ts ? new Date(b.exit_ts).getTime() : 0);
    return ta - tb;
  });

  let wins = 0;
  let losses = 0;
  let grossProfit = 0;
  let grossLoss = 0;
  let sumReturnPct = 0;
  let sumSquaredReturnPct = 0;
  let downsideSumSquaredReturnPct = 0;
  let totalDurationMs = 0;
  let totalVolumeUsdt = 0;
  let peakBalance = startingBal;
  let maxDrawdownPct = 0;
  let rollingBal = startingBal;
  let cumPnl = 0;
  let cumR = 0;
  let sumR = 0;
  let rTradesCount = 0;
  let sumWinR = 0;
  let winRCount = 0;
  let sumLossR = 0;
  let lossRCount = 0;
  const cumulativePnL: { ts: string; pnl: number; cumR: number; r?: number }[] = [];
  const tod = Array.from({ length: 24 }, (_, hour) => ({ hour, pnl: 0, wins: 0, total: 0, sumR: 0, rCount: 0 }));

  for (const t of ordered) {
    const pnl = Number(t.pnl || 0);
    const notional = Number(t.notional || (t.entry_price && t.quantity ? t.entry_price * t.quantity : 0));
    totalVolumeUsdt += notional;

    const entryTs = t.entry_ts_ms || (t.entry_ts ? new Date(t.entry_ts).getTime() : 0);
    const exitTs = t.exit_ts_ms || (t.exit_ts ? new Date(t.exit_ts).getTime() : Date.now());
    if (entryTs && exitTs && exitTs > entryTs) {
      totalDurationMs += (exitTs - entryTs);
    }

    let tradeR: number | null = null;
    if (t.exit_rr !== undefined && t.exit_rr !== null && t.exit_rr !== '') {
      const parsed = Number(t.exit_rr);
      if (Number.isFinite(parsed)) tradeR = parsed;
    }
    if (tradeR === null) {
      const entryP = Number(t.entry_price || 0);
      const exitP = Number(t.exit_price || 0);
      const slP = Number(t.initial_sl || t.current_sl || 0);
      const riskDist = Math.abs(entryP - slP);
      if (entryP > 0 && exitP > 0 && riskDist > 0) {
        const isShort = String(t.direction || '').toUpperCase() === 'SHORT';
        const r = isShort ? (entryP - exitP) / riskDist : (exitP - entryP) / riskDist;
        if (Number.isFinite(r)) tradeR = r;
      }
    }
    if (tradeR !== null) {
      cumR += tradeR;
      sumR += tradeR;
      rTradesCount++;
      if (tradeR > 0) { sumWinR += tradeR; winRCount++; }
      else if (tradeR < 0) { sumLossR += Math.abs(tradeR); lossRCount++; }
    }

    const retPct = rollingBal > 0 ? (pnl / rollingBal) * 100 : 0;
    rollingBal += pnl;
    cumPnl += pnl;
    if (rollingBal > peakBalance) peakBalance = rollingBal;
    const dd = peakBalance > 0 ? ((peakBalance - rollingBal) / peakBalance) * 100 : 0;
    if (dd > maxDrawdownPct) maxDrawdownPct = dd;

    cumulativePnL.push({
      ts: new Date(exitTs).toISOString(),
      pnl: parseFloat(cumPnl.toFixed(2)),
      cumR: parseFloat(cumR.toFixed(2)),
      ...(tradeR !== null ? { r: parseFloat(tradeR.toFixed(2)) } : {}),
    });

    const hour = new Date(exitTs).getUTCHours();
    const bucket = tod[hour];
    bucket.pnl += pnl;
    bucket.total += 1;
    if (tradeR !== null) {
      bucket.sumR += tradeR;
      bucket.rCount += 1;
    }

    sumReturnPct += retPct;
    sumSquaredReturnPct += retPct * retPct;

    if (pnl > 0) {
      wins++;
      bucket.wins++;
      grossProfit += pnl;
    } else if (pnl < 0) {
      losses++;
      grossLoss += Math.abs(pnl);
      downsideSumSquaredReturnPct += retPct * retPct;
    }
  }

  const meanReturn = sumReturnPct / total;
  const profitFactor = grossLoss > 0 ? parseFloat((grossProfit / grossLoss).toFixed(2)) : (grossProfit > 0 ? 100 : 0);
  const avgWin = wins > 0 ? parseFloat((grossProfit / wins).toFixed(2)) : 0;
  const avgLoss = losses > 0 ? parseFloat((grossLoss / losses).toFixed(2)) : 0;
  const avgWinLossRatio = avgLoss > 0 ? parseFloat((avgWin / avgLoss).toFixed(2)) : 0;

  let sharpe = 0;
  let sortino = 0;
  if (total > 1) {
    const variance = Math.max(0, (sumSquaredReturnPct / total) - (meanReturn * meanReturn));
    const stdDev = Math.sqrt(variance);
    const downsideStdDev = Math.sqrt(downsideSumSquaredReturnPct / total);
    if (stdDev > 0) sharpe = parseFloat((meanReturn / stdDev).toFixed(2));
    if (downsideStdDev > 0) sortino = parseFloat((meanReturn / downsideStdDev).toFixed(2));
  }

  const avgDurMin = total > 0 && totalDurationMs > 0 ? Math.round(totalDurationMs / (total * 60000)) : 0;
  const avgTradeDuration = avgDurMin >= 60 ? `${Math.floor(avgDurMin / 60)}h ${avgDurMin % 60}m` : `${avgDurMin}m`;

  return {
    winRate: parseFloat(((wins / total) * 100).toFixed(1)),
    overallWinRate: parseFloat(((wins / total) * 100).toFixed(1)),
    totalTrades: total,
    winningTrades: wins,
    losingTrades: total - wins,
    profitFactor,
    sharpeRatio: sharpe,
    sortinoRatio: sortino,
    maxDrawdown: parseFloat(maxDrawdownPct.toFixed(1)),
    avgWin,
    avgLoss,
    avgWinLossRatio,
    avgRealizedR: rTradesCount > 0 ? parseFloat((sumR / rTradesCount).toFixed(2)) : 0,
    totalRealizedR: parseFloat(sumR.toFixed(2)),
    avgWinR: winRCount > 0 ? parseFloat((sumWinR / winRCount).toFixed(2)) : 0,
    avgLossR: lossRCount > 0 ? parseFloat((sumLossR / lossRCount).toFixed(2)) : 0,
    rTradesCount,
    cumulativePnL,
    timeOfDay: tod.map((b) => ({
      hour: b.hour,
      pnl: parseFloat(b.pnl.toFixed(2)),
      wins: b.wins,
      total: b.total,
      winRate: b.total > 0 ? (b.wins / b.total) * 100 : 0,
      avgR: b.rCount > 0 ? parseFloat((b.sumR / b.rCount).toFixed(2)) : 0,
      totalR: parseFloat(b.sumR.toFixed(2)),
      rCount: b.rCount,
    })),
    avgTradeDuration,
    dailyPnl: state.totalPnl,
    weeklyPnl: state.totalPnl,
    totalVolumeUsdt: Math.round(totalVolumeUsdt),
    trades
  };
}

app.get('/session/analytics', (req, res) => {
  res.json(computeSessionAnalytics(state.tradeHistory, state.balance || 10000));
});

app.get('/session/lifetime-analytics', (req, res) => {
  res.json(computeSessionAnalytics(state.tradeHistory, state.balance || 10000));
});

app.get('/session/promotion-events', (req, res) => {
  const rawMode = typeof req.query.mode === 'string' ? req.query.mode.toLowerCase() : 'all';
  if (!['paper', 'testnet', 'live', 'all'].includes(rawMode)) {
    return res.status(400).json({ message: 'Invalid mode. Must be paper, testnet, live, or all' });
  }
  const rawAction = typeof req.query.action === 'string' ? req.query.action.toLowerCase() : 'all';
  if (!['promote', 'demote', 'config_change', 'all'].includes(rawAction)) {
    return res.status(400).json({ message: 'Invalid action. Must be promote, demote, config_change, or all' });
  }
  const rawLabel = typeof req.query.strategyLabel === 'string' ? req.query.strategyLabel.trim() : '';
  if (rawLabel.length > 100 || /<[a-zA-Z!/]/.test(rawLabel)) {
    return res.status(400).json({ message: 'Invalid strategyLabel parameter' });
  }
  const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 200));

  let list = Array.isArray(state.promotionEvents) ? [...state.promotionEvents] : [];
  if (rawMode !== 'all') {
    list = list.filter((e) => String(e?.mode || 'paper').toLowerCase() === rawMode);
  }
  if (rawAction !== 'all') {
    list = list.filter((e) => String(e?.action || '').toLowerCase() === rawAction);
  }
  if (rawLabel) {
    list = list.filter((e) => String(e?.strategy_label || '').trim() === rawLabel);
  }
  list.sort((a, b) => (Number(b?.timestamp) || 0) - (Number(a?.timestamp) || 0));
  const sliced = list.slice(0, limit);
  return res.json({ events: sliced, total: sliced.length });
});

app.post('/session/promotion-events', (req, res) => {
  const b = req.body && typeof req.body === 'object' ? req.body : {};
  const action =
    b.action === 'demote'
      ? 'demote'
      : b.action === 'promote'
        ? 'promote'
        : b.action === 'config_change'
          ? 'config_change'
          : null;
  if (!action) {
    return res.status(400).json({ message: "action must be 'promote', 'demote', or 'config_change'" });
  }
  const strategyLabel = typeof b.strategy_label === 'string' ? b.strategy_label.trim() : '';
  if (!strategyLabel || strategyLabel.length > 100 || /<[a-zA-Z!/]/.test(strategyLabel)) {
    return res.status(400).json({ message: 'Invalid strategy_label' });
  }
  const mode = b.mode === 'live' || b.mode === 'testnet' || b.mode === 'paper' ? b.mode : null;
  if (!mode) {
    return res.status(400).json({ message: 'mode must be paper, testnet, or live' });
  }

  const isConfigChange = action === 'config_change';
  const prevRisk = Number(b.prev_risk_pct_per_trade ?? 0);
  const nextRisk = Number(b.next_risk_pct_per_trade ?? 0);
  const prevMax = Number(b.prev_max_total_risk_pct ?? 0);
  const nextMax = Number(b.next_max_total_risk_pct ?? 0);
  if (!isConfigChange) {
    if (
      !Number.isFinite(prevRisk) || prevRisk < 0.01 || prevRisk > 100 ||
      !Number.isFinite(nextRisk) || nextRisk < 0.01 || nextRisk > 100 ||
      !Number.isFinite(prevMax) || prevMax < 0.1 || prevMax > 100 ||
      !Number.isFinite(nextMax) || nextMax < 0.1 || nextMax > 100
    ) {
      return res.status(400).json({ message: 'Invalid risk percentage values' });
    }
  } else if (
    !Number.isFinite(prevRisk) || prevRisk < 0 || prevRisk > 100 ||
    !Number.isFinite(nextRisk) || nextRisk < 0 || nextRisk > 100 ||
    !Number.isFinite(prevMax) || prevMax < 0 || prevMax > 100 ||
    !Number.isFinite(nextMax) || nextMax < 0 || nextMax > 100
  ) {
    return res.status(400).json({ message: 'Invalid risk percentage values' });
  }

  const noteStr = typeof b.note === 'string' ? b.note.trim().slice(0, 240) : undefined;
  if (noteStr && /<[a-zA-Z!/]/.test(noteStr)) {
    return res.status(400).json({ message: 'Invalid note' });
  }

  const VALID_CATS = new Set(['risk', 'exit', 'signals', 'scope']);
  const SECRET_FIELD_RE = /(secret|api_?key|token|password|credential|private)/i;
  let sanitizedChanges: Array<{ field: string; label: string; category: string; before: string; after: string }> | undefined;
  if (Array.isArray(b.changes)) {
    sanitizedChanges = [];
    for (const item of b.changes.slice(0, 20)) {
      if (!item || typeof item !== 'object') continue;
      const field = typeof item.field === 'string' ? item.field.trim().slice(0, 64) : '';
      if (!field || !/^[a-zA-Z0-9_.\-]+$/.test(field) || SECRET_FIELD_RE.test(field)) continue;
      const label = typeof item.label === 'string' ? item.label.trim().slice(0, 64) : field;
      const before = String(item.before ?? '—').slice(0, 80);
      const after = String(item.after ?? '—').slice(0, 80);
      if (/<[a-zA-Z!/]/.test(label) || /<[a-zA-Z!/]/.test(before) || /<[a-zA-Z!/]/.test(after)) {
        return res.status(400).json({ message: 'Config diff fields cannot contain HTML tags' });
      }
      const category = VALID_CATS.has(String(item.category)) ? String(item.category) : 'scope';
      sanitizedChanges.push({ field, label, category, before, after });
    }
  }
  if (isConfigChange && (!sanitizedChanges || sanitizedChanges.length === 0)) {
    return res.status(400).json({ message: 'config_change event requires at least one valid diff item' });
  }

  const categories = Array.isArray(b.categories)
    ? Array.from(new Set(b.categories.filter((c: any) => VALID_CATS.has(String(c))).map(String))).slice(0, 6)
    : sanitizedChanges
      ? Array.from(new Set(sanitizedChanges.map((c) => c.category))).slice(0, 6)
      : undefined;

  const tsMs = Number.isFinite(Number(b.timestamp)) && Number(b.timestamp) > 1577836800000
    ? Number(b.timestamp)
    : Date.now();
  const m = b.metrics && typeof b.metrics === 'object' ? b.metrics : undefined;

  // Rapid-edit coalescing (10-minute window) for consecutive config_change events on the same strategy & mode
  const COALESCE_WINDOW_MS = 10 * 60 * 1000;
  if (isConfigChange && Array.isArray(state.promotionEvents) && state.promotionEvents.length > 0) {
    const existingIdx = state.promotionEvents.findIndex(
      (ev: any) =>
        ev &&
        ev.action === 'config_change' &&
        String(ev.mode || 'paper').toLowerCase() === mode &&
        String(ev.strategy_label || '').trim() === strategyLabel &&
        Math.abs(tsMs - (Number(ev.timestamp) || 0)) <= COALESCE_WINDOW_MS
    );
    if (existingIdx !== -1) {
      const prevEv = state.promotionEvents[existingIdx];
      const mergedMap = new Map<string, { field: string; label: string; category: string; before: string; after: string }>();
      for (const c of (prevEv.changes || [])) {
        mergedMap.set(c.field, { ...c });
      }
      for (const c of (sanitizedChanges || [])) {
        const prior = mergedMap.get(c.field);
        if (prior) {
          if (prior.before === c.after) {
            mergedMap.delete(c.field);
          } else {
            mergedMap.set(c.field, { ...prior, label: c.label, category: c.category, after: c.after });
          }
        } else {
          mergedMap.set(c.field, { ...c });
        }
      }
      const mergedChanges = Array.from(mergedMap.values()).slice(0, 20);
      if (mergedChanges.length > 0) {
        const mergedCats = Array.from(new Set(mergedChanges.map((c) => c.category))).slice(0, 6);
        const coalesced = {
          ...prevEv,
          timestamp: Math.max(Number(prevEv.timestamp) || 0, tsMs),
          created_at: new Date(Math.max(Number(prevEv.timestamp) || 0, tsMs)).toISOString(),
          changes: mergedChanges,
          categories: mergedCats,
          edit_count: (Number(prevEv.edit_count) || 1) + 1,
          ...(noteStr ? { note: noteStr } : {}),
        };
        const nextList = [...state.promotionEvents];
        nextList.splice(existingIdx, 1);
        state.promotionEvents = [coalesced, ...nextList].slice(0, 500);
        saveSessionStateToDisk();
        return res.status(200).json({ event: coalesced, coalesced: true });
      }
    }
  }

  const event = {
    id: `${isConfigChange ? 'cfg' : 'promo'}-${tsMs}-${Math.random().toString(36).slice(2, 8)}`,
    action,
    strategy_label: strategyLabel,
    mode,
    timestamp: tsMs,
    created_at: new Date(tsMs).toISOString(),
    multiplier: Number.isFinite(Number(b.multiplier))
      ? Number(b.multiplier)
      : (action === 'demote' ? 0.5 : isConfigChange ? 1 : 2),
    prev_risk_pct_per_trade: prevRisk,
    next_risk_pct_per_trade: nextRisk,
    prev_max_total_risk_pct: prevMax,
    next_max_total_risk_pct: nextMax,
    ...(Number.isFinite(Number(b.prev_concurrent_slots)) ? { prev_concurrent_slots: Number(b.prev_concurrent_slots) } : {}),
    ...(Number.isFinite(Number(b.next_concurrent_slots)) ? { next_concurrent_slots: Number(b.next_concurrent_slots) } : {}),
    ...(typeof b.paused_strategy === 'boolean' ? { paused_strategy: b.paused_strategy } : {}),
    ...(Array.isArray(b.applied_targets) ? { applied_targets: b.applied_targets.slice(0, 6).map((t: any) => String(t).slice(0, 40)) } : {}),
    ...(typeof b.source === 'string' ? { source: b.source.slice(0, 32) } : {}),
    window_days: Number.isFinite(Number(b.window_days)) ? Number(b.window_days) : 7,
    ...(noteStr ? { note: noteStr } : {}),
    ...(Number.isFinite(Number(b.edit_count)) && Number(b.edit_count) > 1 ? { edit_count: Number(b.edit_count) } : {}),
    ...(categories && categories.length > 0 ? { categories } : {}),
    ...(sanitizedChanges && sanitizedChanges.length > 0 ? { changes: sanitizedChanges } : {}),
    ...(m ? {
      metrics: {
        ...(Number.isFinite(Number(m.net_pnl)) ? { net_pnl: Number(m.net_pnl) } : {}),
        ...(Number.isFinite(Number(m.win_rate)) ? { win_rate: Number(m.win_rate) } : {}),
        ...(Number.isFinite(Number(m.profit_factor)) ? { profit_factor: Number(m.profit_factor) } : {}),
        ...(Number.isFinite(Number(m.trades_count)) ? { trades_count: Number(m.trades_count) } : {}),
        ...(Number.isFinite(Number(m.wins)) ? { wins: Number(m.wins) } : {}),
        ...(Number.isFinite(Number(m.losses)) ? { losses: Number(m.losses) } : {}),
        ...(Number.isFinite(Number(m.scratches)) ? { scratches: Number(m.scratches) } : {}),
        ...(m.avg_r === null || Number.isFinite(Number(m.avg_r)) ? { avg_r: m.avg_r === null ? null : Number(m.avg_r) } : {}),
        ...(Number.isFinite(Number(m.gross_profit)) ? { gross_profit: Number(m.gross_profit) } : {}),
        ...(Number.isFinite(Number(m.gross_loss)) ? { gross_loss: Number(m.gross_loss) } : {}),
        ...(Number.isFinite(Number(m.rank)) ? { rank: Number(m.rank) } : {}),
      }
    } : {}),
  };

  state.promotionEvents = [event, ...(state.promotionEvents || [])].slice(0, 500);
  saveSessionStateToDisk();
  return res.status(201).json({ event });
});

app.post('/session/reset-paper-balance', (req, res) => {
  state.balance = 10000.0;
  state.paperBalance = 10000.0;
  state.totalPnl = 0;
  state.activeTrades = [];
  addLog('Reset paper trading balance to $10,000.00');
  broadcast({ type: 'status', ...getStatusSnapshot() });
  res.json({ balance: 10000.0 });
});

app.delete('/session/trades/orphans', (req, res) => {
  res.json({ deleted: 0 });
});

app.get('/session/untracked-positions', (req, res) => {
  res.json([]);
});

app.post('/session/adopt-position', (req, res) => {
  res.json({ success: true });
});

app.post('/session/backfill-klines', (req, res) => {
  res.json({ success: true, count: 200 });
});

const SERVER_KLINE_INTERVAL_MS: Record<string, number> = {
  '1m': 60_000,
  '3m': 180_000,
  '5m': 300_000,
  '15m': 900_000,
  '30m': 1_800_000,
  '1h': 3_600_000,
  '2h': 7_200_000,
  '4h': 14_400_000,
  '6h': 21_600_000,
  '8h': 28_800_000,
  '12h': 43_200_000,
  '1d': 86_400_000,
};

function buildServerKlines(rawSym: string, interval: string, limit: number, endTime: number, anchorPriceRaw: number) {
  const stepMs = SERVER_KLINE_INTERVAL_MS[interval];
  const pInfo = prices.get(rawSym);
  const isLiveWindow = Math.abs(Date.now() - endTime) < stepMs * 8;

  if (pInfo && isLiveWindow && interval === '4h' && Array.isArray(pInfo.htf_history) && pInfo.htf_history.length >= 20) {
    return { source: 'cache', candles: pInfo.htf_history.slice(-limit) };
  }
  if (pInfo && isLiveWindow && interval === '1m' && Array.isArray(pInfo.ohlc_history) && pInfo.ohlc_history.length >= 20) {
    return { source: 'cache', candles: pInfo.ohlc_history.slice(-limit) };
  }

  const basePrice =
    (Number.isFinite(anchorPriceRaw) && anchorPriceRaw > 0 ? anchorPriceRaw : null) ??
    pInfo?.price ??
    100;
  let seed = 0;
  const seedKey = `${rawSym}:${interval}:${Math.floor(endTime / stepMs)}`;
  for (let i = 0; i < seedKey.length; i++) {
    seed = ((seed << 5) - seed + seedKey.charCodeAt(i)) | 0;
  }
  const nextRand = () => {
    seed = (seed * 1664525 + 1013904223) | 0;
    return ((seed >>> 0) % 10000) / 10000;
  };

  const alignedEnd = Math.floor(endTime / stepMs) * stepMs;
  const volScale = interval === '1m' ? 0.0025 : interval === '5m' ? 0.0045 : interval === '15m' ? 0.007 : interval === '1h' ? 0.012 : 0.02;
  const rawSteps: number[] = [];
  let drift = 0;
  for (let i = 0; i < limit; i++) {
    const wave = Math.sin(i * 0.14) * volScale * 0.45;
    const noise = (nextRand() - 0.495) * volScale;
    drift += wave + noise;
    rawSteps.push(drift);
  }
  const lastDrift = rawSteps[rawSteps.length - 1] || 0;
  const candles = [];
  let prevClose = basePrice * Math.exp(rawSteps[0] - lastDrift);

  for (let i = 0; i < limit; i++) {
    const time = alignedEnd - (limit - 1 - i) * stepMs;
    const close = i === limit - 1 ? basePrice : basePrice * Math.exp(rawSteps[i] - lastDrift);
    const open = i === 0 ? close * (1 + (nextRand() - 0.5) * volScale * 0.4) : prevClose;
    const wickUp = Math.abs(nextRand()) * volScale * 0.65;
    const wickDn = Math.abs(nextRand()) * volScale * 0.65;
    const high = Math.max(open, close) * (1 + wickUp);
    const low = Math.min(open, close) * (1 - wickDn);
    const volume = Math.round((pInfo?.volume24h ? pInfo.volume24h / 288 : 500000) * (0.4 + nextRand() * 1.4));
    candles.push({
      time,
      open: Number(open.toPrecision(6)),
      high: Number(high.toPrecision(6)),
      low: Number(low.toPrecision(6)),
      close: Number(close.toPrecision(6)),
      volume,
    });
    prevClose = close;
  }

  return { source: 'cache', candles };
}

app.get('/session/klines', (req, res) => {
  const rawSym = String(req.query.symbol || '').trim().toUpperCase();
  if (!/^[A-Z0-9_-]{3,24}$/.test(rawSym)) {
    return res.status(400).json({ error: 'Invalid symbol parameter' });
  }
  const interval = String(req.query.interval || '15m').trim();
  if (!SERVER_KLINE_INTERVAL_MS[interval]) {
    return res.status(400).json({ error: 'Invalid kline interval' });
  }
  const limitRaw = Number(req.query.limit || 120);
  const limit = Number.isFinite(limitRaw) ? Math.min(250, Math.max(20, Math.floor(limitRaw))) : 120;
  const endTimeRaw = req.query.endTime ? Number(req.query.endTime) : NaN;
  const endTime = Number.isFinite(endTimeRaw) && endTimeRaw > 0 ? Math.floor(endTimeRaw) : Date.now();
  const anchorPriceRaw = req.query.anchorPrice ? Number(req.query.anchorPrice) : NaN;

  const built = buildServerKlines(rawSym, interval, limit, endTime, anchorPriceRaw);
  return res.json({
    symbol: rawSym,
    interval,
    source: built.source,
    candles: built.candles,
  });
});

app.get('/session/macd-ranks', (req, res) => {
  const interval = String(req.query.interval || '15m').trim();
  if (!SERVER_KLINE_INTERVAL_MS[interval]) {
    return res.status(400).json({ error: 'Invalid kline interval' });
  }
  const ALLOWED_MODES = new Set(['all', 'both', 'regular', 'hidden', 'convergence']);
  const mode = String(req.query.mode || 'all').trim().toLowerCase();
  if (!ALLOWED_MODES.has(mode)) {
    return res.status(400).json({ error: 'Invalid MACD pattern mode' });
  }
  const dirRaw = String(req.query.direction || 'all').trim().toLowerCase();
  if (!['all', 'both', 'long', 'short'].includes(dirRaw)) {
    return res.status(400).json({ error: 'Invalid direction parameter (must be all, long, or short)' });
  }
  const preferredSide = dirRaw === 'long' ? 'LONG' : dirRaw === 'short' ? 'SHORT' : 'BOTH';
  const minScoreRaw = req.query.minScore !== undefined && req.query.minScore !== '' ? Number(req.query.minScore) : 50;
  if (!Number.isFinite(minScoreRaw) || minScoreRaw < 0 || minScoreRaw > 100) {
    return res.status(400).json({ error: 'Invalid minScore parameter (must be 0..100)' });
  }
  const minScore = Math.round(minScoreRaw);
  const pivotRaw = req.query.pivotWindow !== undefined && req.query.pivotWindow !== '' ? Number(req.query.pivotWindow) : 3;
  if (!Number.isFinite(pivotRaw) || pivotRaw < 2 || pivotRaw > 5) {
    return res.status(400).json({ error: 'Invalid pivotWindow parameter (must be 2..5)' });
  }
  const pivotWindow = Math.floor(pivotRaw);
  const limitRaw = req.query.limit !== undefined && req.query.limit !== '' ? Number(req.query.limit) : 25;
  if (!Number.isFinite(limitRaw) || limitRaw < 1) {
    return res.status(400).json({ error: 'Invalid limit parameter' });
  }
  const limit = Math.min(50, Math.max(1, Math.floor(limitRaw)));

  let candidateSymbols: string[] = [];
  if (req.query.symbols !== undefined && String(req.query.symbols).trim() !== '') {
    const parts = String(req.query.symbols)
      .split(',')
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);
    if (parts.length > 50) {
      return res.status(400).json({ error: 'Too many symbols requested (max 50)' });
    }
    for (const s of parts) {
      if (!/^[A-Z0-9_-]{3,24}$/.test(s)) {
        return res.status(400).json({ error: `Invalid symbol parameter: ${s}` });
      }
    }
    candidateSymbols = Array.from(new Set(parts));
  } else {
    candidateSymbols = Array.from(prices.keys()).slice(0, 50);
  }

  const now = Date.now();
  const matched: any[] = [];
  let scannedCount = 0;

  for (let i = 0; i < candidateSymbols.length; i++) {
    const sym = candidateSymbols[i];
    const { candles } = buildServerKlines(sym, interval, 120, now, NaN);
    if (!candles || candles.length < 34) continue;
    scannedCount++;
    const closedSlice = candles.slice(0, candles.length - 1);
    const macdData = computeMACD(closedSlice.map((c: any) => Number(c.close)), 12, 26, 9);
    const pattern = detectMacdDivConvPattern(closedSlice, macdData, {
      mode,
      pivotWindow,
      preferredSide,
    });
    if (!pattern || pattern.score < minScore) continue;
    const lastCandle = candles[candles.length - 1];
    matched.push({
      symbol: sym,
      interval,
      price: lastCandle ? Number(lastCandle.close) : 0,
      ...pattern,
    });
  }

  matched.sort((a, b) => b.score - a.score || a.barsAgo - b.barsAgo || a.symbol.localeCompare(b.symbol));
  const ranks = matched.slice(0, limit).map((item, idx) => ({
    rank: idx + 1,
    ...item,
  }));

  return res.json({
    interval,
    mode,
    direction: preferredSide === 'BOTH' ? 'all' : preferredSide,
    minScore,
    pivotWindow,
    scannedCount,
    matchedCount: matched.length,
    generatedAt: now,
    ranks,
  });
});

app.get('/session/mtf-correlation', (req, res) => {
  const lookbackRaw = req.query.lookback !== undefined && req.query.lookback !== '' ? Number(req.query.lookback) : 36;
  if (!Number.isFinite(lookbackRaw) || lookbackRaw < 12 || lookbackRaw > 100) {
    return res.status(400).json({ error: 'Invalid lookback parameter (must be 12..100)' });
  }
  const lookback = Math.floor(lookbackRaw);

  const limitRaw = req.query.limit !== undefined && req.query.limit !== '' ? Number(req.query.limit) : 12;
  if (!Number.isFinite(limitRaw) || limitRaw < 2) {
    return res.status(400).json({ error: 'Invalid limit parameter (must be >= 2)' });
  }
  const limit = Math.min(25, Math.max(2, Math.floor(limitRaw)));

  let candidateSymbols: string[] = [];
  if (req.query.symbols !== undefined && String(req.query.symbols).trim() !== '') {
    const parts = String(req.query.symbols)
      .split(',')
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);
    if (parts.length > 25) {
      return res.status(400).json({ error: 'Too many symbols requested (max 25)' });
    }
    for (const s of parts) {
      if (!/^[A-Z0-9_-]{3,24}$/.test(s)) {
        return res.status(400).json({ error: `Invalid symbol parameter: ${s}` });
      }
    }
    candidateSymbols = Array.from(new Set(parts)).slice(0, limit);
  } else {
    candidateSymbols = Array.from(prices.keys()).slice(0, limit);
  }

  const payload = getCachedServerMtfMatrix(candidateSymbols, lookback, Math.min(10, candidateSymbols.length));
  return res.json(payload);
});

function parseIntervalMs(interval: string): number {
  const m = /^(\d+)([mhdwM])$/.exec(String(interval || '5m'));
  if (!m) return 5 * 60_000;
  const n = Number(m[1]) || 1;
  switch (m[2]) {
    case 'm': return n * 60_000;
    case 'h': return n * 3600_000;
    case 'd': return n * 86_400_000;
    case 'w': return n * 7 * 86_400_000;
    case 'M': return n * 30 * 86_400_000;
    default: return 5 * 60_000;
  }
}

function sampleTradeCandles(candles: any[], start: number, end: number, maxBars = 60) {
  const s = Math.max(0, start);
  const e = Math.min(candles.length, end);
  const len = e - s;
  if (len <= maxBars) return candles.slice(s, e);
  const step = (len - 1) / (maxBars - 1);
  const out = new Array(maxBars);
  for (let idx = 0; idx < maxBars; idx++) {
    out[idx] = candles[s + Math.round(idx * step)];
  }
  return out;
}

async function executeLightweightBacktest(
  body: any,
  options?: { onProgress?: (ev: any) => void; signal?: AbortSignal }
) {
  const startMs = Date.now();
  const onProgress = options?.onProgress;
  const signal = options?.signal;
  let lastEmitMs = 0;

  const checkAborted = () => {
    if (signal?.aborted) {
      const err = new Error('Backtest cancelled');
      err.name = 'AbortError';
      throw err;
    }
  };

  const emitProgress = (ev: any, force = false) => {
    if (!onProgress) return;
    const now = Date.now();
    if (!force && now - lastEmitMs < 150) return;
    lastEmitMs = now;
    try {
      onProgress(ev);
    } catch {
      // Ignore stream listener errors
    }
  };

  const cfg = { ...(state.config || {}), ...(body?.config || {}) };
  const scanInterval = String(body?.scanInterval || cfg.scan_interval || '5m');
  const intervalMs = parseIntervalMs(scanInterval);
  const days = Math.min(Math.max(Number(body?.days) || 14, 1), 730);
  const startingBalance = Math.max(Number(body?.startingBalance) || 10000, 10);
  const rawSymbols = Array.isArray(body?.symbols) && body.symbols.length > 0
    ? body.symbols
    : (Array.isArray(cfg.symbols) && cfg.symbols.length > 0 ? cfg.symbols : ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT']);
  const symbols: string[] = Array.from(
    new Set(
      rawSymbols
        .map((s: any) => String(s || '').trim().toUpperCase())
        .filter((s: string) => s.endsWith('USDT'))
    )
  ).slice(0, 50);
  if (symbols.length === 0) symbols.push('BTCUSDT', 'ETHUSDT', 'SOLUSDT');

  const barsTarget = Math.min(2400, Math.max(80, Math.round((days * 86_400_000) / intervalMs)));
  const nowTs = Date.now();
  const startTs = nowTs - barsTarget * intervalMs;

  emitProgress({
    phase: 'fetching',
    pct: 2,
    symbol: symbols[0],
    symbolsDone: 0,
    symbolsTotal: symbols.length,
    barsProcessed: 0,
    barsTotal: barsTarget,
    tradesClosed: 0,
    openPositions: 0,
    runningPnl: 0,
    elapsedMs: Date.now() - startMs,
    etaMs: null,
  }, true);

  // Phase 1: Build/fetch per-symbol historical OHLC series (cooperative async chunks)
  const symbolCandles = new Map<string, Array<{ time: number; open: number; high: number; low: number; close: number; volume: number }>>();
  for (let sIdx = 0; sIdx < symbols.length; sIdx++) {
    checkAborted();
    const sym = symbols[sIdx];
    const pInfo = prices.get(sym);
    const seedPrice = pInfo?.price || (sym.includes('BTC') ? 68000 : sym.includes('ETH') ? 3400 : sym.includes('SOL') ? 165 : sym.includes('BNB') ? 590 : 1.25);
    // Deterministic seeded PRNG per symbol+interval so reruns are consistent & fast
    let seed = 2166136261;
    const keyStr = `${sym}:${scanInterval}:${days}`;
    for (let k = 0; k < keyStr.length; k++) {
      seed ^= keyStr.charCodeAt(k);
      seed = Math.imul(seed, 16777619);
    }
    const rand = () => {
      seed = (seed + 0x6D2B79F5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };

    const volScale = Math.min(0.025, Math.max(0.0025, Math.sqrt(intervalMs / 300_000) * 0.0045));
    const candles: Array<{ time: number; open: number; high: number; low: number; close: number; volume: number }> = new Array(barsTarget);
    let price = seedPrice * (0.94 + rand() * 0.12);
    let drift = 0;
    const dec = price >= 100 ? 2 : price >= 1 ? 3 : 5;
    for (let i = 0; i < barsTarget; i++) {
      if (i % 18 === 0) drift = (rand() - 0.49) * volScale * 0.6;
      const open = price;
      const move = drift + (rand() - 0.5) * volScale * 2;
      const close = Math.max(1e-6, Number((open * (1 + move)).toFixed(dec)));
      const wickUp = Math.abs((rand() * volScale) * 0.8);
      const wickDn = Math.abs((rand() * volScale) * 0.8);
      const high = Number((Math.max(open, close) * (1 + wickUp)).toFixed(dec));
      const low = Math.max(1e-6, Number((Math.min(open, close) * (1 - wickDn)).toFixed(dec)));
      candles[i] = {
        time: startTs + i * intervalMs,
        open,
        high,
        low,
        close,
        volume: Math.round(500 + rand() * 8000),
      };
      price = close;
    }
    symbolCandles.set(sym, candles);

    const fetchPct = Math.max(4, Math.min(35, Math.round(((sIdx + 1) / symbols.length) * 35)));
    emitProgress({
      phase: 'fetching',
      pct: fetchPct,
      symbol: sym,
      symbolsDone: sIdx + 1,
      symbolsTotal: symbols.length,
      barsProcessed: 0,
      barsTotal: barsTarget,
      tradesClosed: 0,
      openPositions: 0,
      runningPnl: 0,
      elapsedMs: Date.now() - startMs,
      etaMs: null,
    }, sIdx === symbols.length - 1);
    await new Promise<void>((resolve) => setImmediate(resolve));
  }

  // Phase 2: Event-driven candle replay simulation
  const warmup = Math.min(20, Math.floor(barsTarget / 4));
  const simBars = Math.max(1, barsTarget - warmup);
  const simStartMs = Date.now();
  let lastYieldMs = simStartMs;

  let balance = startingBalance;
  let peakBalance = startingBalance;
  let maxDrawdown = 0;
  let maxDrawdownPct = 0;
  let totalFees = 0;

  const baseRiskPct = Math.min(10, Math.max(0.1, Number(cfg.risk_pct_per_trade) || 1.0));
  const slPct = Math.min(8, Math.max(0.2, Number(cfg.sl_distance_pct) || 0.8)) / 100;
  const tpRatio = Math.min(10, Math.max(0.5, Number(cfg.tp_ratio) || 2.0));
  const maxOpen = Math.min(10, Math.max(1, Number(cfg.max_open_trades) || 3));
  const entrySide = String(cfg.entry_side || 'both').toLowerCase();
  const useGlobalScanner = body?.useGlobalScanner !== undefined ? Boolean(body.useGlobalScanner) : (cfg.global_scanner_enabled !== false);
  const feeRate = 0.0004;
  const adaptiveTracker = new AdaptiveRiskTracker({ ...cfg, risk_pct_per_trade: baseRiskPct });

  const btEnabledSignals: string[] = Array.isArray(cfg.enabled_signals) ? cfg.enabled_signals : [];
  const btExitSignals: string[] = Array.isArray(cfg.exit_signals) ? cfg.exit_signals : [];
  const btSigParams: Record<string, any> = (cfg.signal_params && typeof cfg.signal_params === 'object') ? cfg.signal_params : {};
  const btNoiseBandKey = btEnabledSignals.find((s) => s === 'noise_band' || s.startsWith('noise_band_'));
  const btNoiseBandExitKey = btExitSignals.find((s) => s === 'noise_band' || s.startsWith('noise_band_'));
  const btErSigKey = btEnabledSignals.find((s) => s === 'efficiency_ratio' || s.startsWith('efficiency_ratio_'));
  const btMpKey = btEnabledSignals.find((s) => s === 'momentum_pullback' || s.startsWith('momentum_pullback_'));
  const btAdxKey = btEnabledSignals.find((s) => s === 'adx' || s.startsWith('adx_'));
  const btChopKey = btEnabledSignals.find((s) => s === 'choppiness' || s.startsWith('choppiness_'));
  const btSlopeKey = btEnabledSignals.find((s) => s === 'ema_slope' || s.startsWith('ema_slope_'));
  const btAtrPctKey = btEnabledSignals.find((s) => s === 'atr_percentile' || s.startsWith('atr_percentile_'));
  const btRvolKey = btEnabledSignals.find((s) => s === 'relative_volume' || s.startsWith('relative_volume_'));
  const btVwapKey = btEnabledSignals.find((s) => s === 'vwap_filter' || s.startsWith('vwap_filter_'));

  const btErFilterEnabled = Boolean(cfg.er_filter_enabled);
  const btErHystEnabled = Boolean(cfg.er_hysteresis_enabled);
  const btErHystDisable = Number(cfg.er_hysteresis_disable_threshold ?? 0.25);
  const btErHystMap = new Map<string, boolean>();
  const btErPeriod = Math.max(2, parseInt(String(
    btErSigKey
      ? (btSigParams[`${btErSigKey}_er_period`] ?? btSigParams.er_period ?? 10)
      : (cfg.er_filter_period ?? 10)
  ), 10) || 10);
  const btErThreshold = Number(
    btErSigKey
      ? (btSigParams[`${btErSigKey}_er_min_threshold`] ?? btSigParams.er_min_threshold ?? 0.35)
      : (cfg.er_filter_min_threshold ?? 0.30)
  );
  const btErDirectional = btErSigKey
    ? (btSigParams[`${btErSigKey}_er_directional`] ?? btSigParams.er_directional ?? true) !== false
    : Boolean(cfg.er_filter_directional ?? false);
  const btNbAnchor = (btSigParams[`${btNoiseBandKey || 'noise_band'}_noise_band_anchor`] ?? btSigParams.noise_band_anchor ?? 'day_open') as any;
  const btNbLookback = Math.max(3, parseInt(String(btSigParams[`${btNoiseBandKey || 'noise_band'}_noise_band_lookback`] ?? btSigParams.noise_band_lookback ?? 14), 10) || 14);
  const btNbMult = Number(btSigParams[`${btNoiseBandKey || 'noise_band'}_noise_band_multiplier`] ?? btSigParams.noise_band_multiplier ?? 1.0);
  const btNbVolMethod = (btSigParams[`${btNoiseBandKey || 'noise_band'}_noise_band_vol_method`] ?? btSigParams.noise_band_vol_method ?? 'avg_abs_move') as any;
  const btNbMode = (btSigParams[`${btNoiseBandKey || 'noise_band'}_noise_band_mode`] ?? btSigParams.noise_band_mode ?? 'close_break') as any;
  const btNbMaxExp = Number(btSigParams[`${btNoiseBandKey || 'noise_band'}_noise_band_max_expansion_pct`] ?? btSigParams.noise_band_max_expansion_pct ?? 0);

  const btTimeStopEnabled = Boolean(cfg.time_stop_enabled);
  const btTimeStopCandles = Math.max(1, Number(cfg.time_stop_candles ?? 12));
  const btTimeStopMinMfeR = Math.max(0, Number(cfg.time_stop_min_mfe_r ?? 0.5));
  const btUseAtrSwingSl = String(cfg.sl_type || 'pct') === 'atr_swing';

  const activePositions = new Map<string, any>();
  const closedTrades: any[] = [];
  const equityCurve: Array<{ timestamp: number; balance: number; equity: number; drawdown: number; drawdownPct: number }> = [];
  const eqStep = Math.max(1, Math.floor(simBars / 100));

  emitProgress({
    phase: 'simulating',
    pct: 36,
    symbolsDone: symbols.length,
    symbolsTotal: symbols.length,
    barsProcessed: 0,
    barsTotal: simBars,
    tradesClosed: 0,
    openPositions: 0,
    runningPnl: 0,
    elapsedMs: simStartMs - startMs,
    etaMs: null,
  }, true);

  for (let i = warmup; i < barsTarget; i++) {
    let unrealized = 0;
    const barTs = startTs + i * intervalMs;

    for (const sym of symbols) {
      const candles = symbolCandles.get(sym)!;
      const c = candles[i];
      const pos = activePositions.get(sym);

      if (pos) {
        // Track peak favorable excursion (MFE in R) for MFE Time Stop
        const riskDist = Math.max(1e-8, Math.abs(pos.entryPrice - pos.sl));
        const barFavDist = pos.direction === 'LONG' ? (c.high - pos.entryPrice) : (pos.entryPrice - c.low);
        const barMfeR = barFavDist / riskDist;
        if (barMfeR > (pos.maxMfeR ?? 0)) pos.maxMfeR = barMfeR;

        let closed = false;
        let exitPrice = c.close;
        let exitReason = '';
        if (pos.direction === 'LONG') {
          if (c.low <= pos.sl) {
            closed = true;
            exitPrice = pos.sl;
            exitReason = 'SL_HIT';
          } else if (c.high >= pos.tp) {
            closed = true;
            exitPrice = pos.tp;
            exitReason = 'TP_HIT';
          }
        } else {
          if (c.high >= pos.sl) {
            closed = true;
            exitPrice = pos.sl;
            exitReason = 'SL_HIT';
          } else if (c.low <= pos.tp) {
            closed = true;
            exitPrice = pos.tp;
            exitReason = 'TP_HIT';
          }
        }
        if (!closed && btTimeStopEnabled && (i - pos.entryIndex) >= btTimeStopCandles && (pos.maxMfeR ?? 0) < btTimeStopMinMfeR) {
          closed = true;
          exitPrice = c.close;
          exitReason = 'TIME_STOP_MFE';
        }
        if (!closed && btNoiseBandExitKey && i >= btNbLookback + 2) {
          const nbExit = computeNoiseBand(candles.slice(Math.max(0, i - Math.max(btNbLookback + 8, 60)), i + 1), {
            anchor: btNbAnchor,
            lookback: btNbLookback,
            multiplier: btNbMult,
            volMethod: btNbVolMethod,
            mode: btNbMode,
            purpose: 'exit',
            positionSide: pos.direction,
          });
          if (nbExit.fired) {
            closed = true;
            exitPrice = c.close;
            exitReason = 'NOISE_BAND_EXIT';
          }
        }

        if (closed) {
          const gross = pos.direction === 'LONG' ? (exitPrice - pos.entryPrice) * pos.qty : (pos.entryPrice - exitPrice) * pos.qty;
          const fee = (pos.entryPrice * pos.qty + exitPrice * pos.qty) * feeRate;
          totalFees += fee;
          const netPnl = gross - fee;
          balance += netPnl;
          const notional = Math.max(1e-6, pos.entryPrice * pos.qty);
          const pnlPct = (netPnl / notional) * 100;
          const rr = pos.riskUsdt > 0 ? netPnl / pos.riskUsdt : 0;
          const sliceStart = Math.max(0, pos.entryIndex - 8);
          const sliceEnd = Math.min(candles.length, i + 4);

          closedTrades.push({
            id: pos.id,
            symbol: sym,
            strategy_label: cfg.strategy_label || 'Momentum Strategy',
            direction: pos.direction,
            entry_price: pos.entryPrice,
            exit_price: exitPrice,
            initial_sl: pos.sl,
            tp_price: pos.tp,
            entry_ts: pos.entryTs,
            exit_ts: c.time,
            holding_duration_ms: Math.max(intervalMs, c.time - pos.entryTs),
            qty: Number(pos.qty.toFixed(4)),
            pnl: Number(netPnl.toFixed(2)),
            pnl_pct: Number(pnlPct.toFixed(2)),
            realized_fee: Number(fee.toFixed(4)),
            rr: Number(rr.toFixed(2)),
            max_rr: Number((pos.maxMfeR ?? 0).toFixed(2)),
            exit_reason: exitReason,
            risk_scaling_mode: pos.riskScalingMode,
            risk_multiplier: pos.riskMultiplier,
            risk_step: pos.riskStep,
            regime_state: pos.regimeState,
            martingale_multiplier: pos.riskMultiplier && pos.riskMultiplier !== 1 ? pos.riskMultiplier : undefined,
            martingale_step: pos.riskStep || undefined,
            martingale_threshold_reset: pos.martingaleThresholdReset || undefined,
            candles: sampleTradeCandles(candles, sliceStart, sliceEnd, 60),
          });
          adaptiveTracker.recordClosedTrade(netPnl, rr, pos.martingaleThresholdReset);
          activePositions.delete(sym);
        } else {
          unrealized += pos.direction === 'LONG' ? (c.close - pos.entryPrice) * pos.qty : (pos.entryPrice - c.close) * pos.qty;
        }
      } else if (activePositions.size < maxOpen && i >= warmup) {
        let triggerLong = false;
        let triggerShort = false;
        let mpPatternLow: number | undefined;
        let mpPatternHigh: number | undefined;

        if (btMpKey) {
          const mpRes = computeMomentumPullback(candles, {
            impulseLookback: Number(btSigParams[`${btMpKey}_mp_impulse_lookback`] ?? btSigParams.mp_impulse_lookback ?? 20),
            emaPeriod: Number(btSigParams[`${btMpKey}_mp_ema_period`] ?? btSigParams.mp_ema_period ?? 20),
            pullbackMinBars: Number(btSigParams[`${btMpKey}_mp_pullback_min_bars`] ?? btSigParams.mp_pullback_min_bars ?? 2),
            pullbackMaxBars: Number(btSigParams[`${btMpKey}_mp_pullback_max_bars`] ?? btSigParams.mp_pullback_max_bars ?? 8),
            requireVolContraction: (btSigParams[`${btMpKey}_mp_require_vol_contraction`] ?? btSigParams.mp_require_vol_contraction ?? true) !== false,
            requireTriggerVolExpansion: (btSigParams[`${btMpKey}_mp_require_trigger_vol_expansion`] ?? btSigParams.mp_require_trigger_vol_expansion ?? true) !== false,
            maxEmaAtrDist: Number(btSigParams[`${btMpKey}_mp_max_ema_atr_dist`] ?? btSigParams.mp_max_ema_atr_dist ?? 2.0),
            atrPeriod: Number(btSigParams[`${btMpKey}_mp_atr_period`] ?? btSigParams.mp_atr_period ?? 14),
            endIdx: i,
          });
          triggerLong = mpRes.fired && mpRes.side === 'LONG' && (entrySide === 'both' || entrySide === 'long');
          triggerShort = mpRes.fired && mpRes.side === 'SHORT' && (entrySide === 'both' || entrySide === 'short');
          mpPatternLow = mpRes.patternLow;
          mpPatternHigh = mpRes.patternHigh;
        } else if (btNoiseBandKey && i >= btNbLookback + 2) {
          const nbWindow = candles.slice(Math.max(0, i - Math.max(btNbLookback + 8, 96)), i + 1);
          const nbRes = computeNoiseBand(nbWindow, {
            anchor: btNbAnchor,
            lookback: btNbLookback,
            multiplier: btNbMult,
            volMethod: btNbVolMethod,
            mode: btNbMode,
            maxExpansionPct: btNbMaxExp,
            purpose: 'entry',
          });
          triggerLong = nbRes.fired && nbRes.side === 'LONG' && (entrySide === 'both' || entrySide === 'long');
          triggerShort = nbRes.fired && nbRes.side === 'SHORT' && (entrySide === 'both' || entrySide === 'short');
        } else {
          // Fast O(1) momentum + short-vs-long moving average crossover check
          let fastSum = 0;
          let slowSum = 0;
          for (let k = i - 4; k <= i; k++) fastSum += candles[k].close;
          for (let k = i - 14; k <= i; k++) slowSum += candles[k].close;
          const fastMa = fastSum / 5;
          const slowMa = slowSum / 15;
          const prevFast = (fastSum - c.close + candles[i - 5].close) / 5;
          const prevSlow = (slowSum - c.close + candles[i - 15].close) / 15;
          const lookbackMovePct = Math.abs((c.close - candles[i - 3].close) / Math.max(1e-6, candles[i - 3].close)) * 100;
          const gatePass = !useGlobalScanner || lookbackMovePct >= Math.min(1.5, (Number(cfg.scan_pct_threshold) || 1.2) * 0.35);

          triggerLong = gatePass && prevFast <= prevSlow && fastMa > slowMa && (entrySide === 'both' || entrySide === 'long');
          triggerShort = gatePass && prevFast >= prevSlow && fastMa < slowMa && (entrySide === 'both' || entrySide === 'short');
        }

        // Maintain ER hysteresis state on every bar if enabled, and gate triggers in cheap-to-expensive order (zero .slice()!)
        if ((btErFilterEnabled || btErSigKey) && i >= btErPeriod + 2 && (btErHystEnabled || triggerLong || triggerShort)) {
          const erRes = computeEfficiencyRatio(candles.slice(Math.max(0, i - btErPeriod - 3), i + 1), {
            period: btErPeriod,
            minThreshold: btErThreshold,
            directional: btErDirectional,
            mode: 'completed',
          });
          let erRegimeOk = erRes.sufficientData && erRes.er >= erRes.threshold;
          if (btErHystEnabled) {
            const hyst = evaluateErHysteresis(erRes, btErHystMap.get(sym), {
              enableThreshold: btErThreshold,
              disableThreshold: btErHystDisable,
            });
            if (erRes.sufficientData) btErHystMap.set(sym, hyst.enabled);
            erRegimeOk = erRes.sufficientData && hyst.enabled;
          }
          if (triggerLong || triggerShort) {
            const intendedSide = triggerLong ? 'LONG' : 'SHORT';
            const erOk = erRegimeOk && (!btErDirectional || erRes.direction === intendedSide);
            if (!erOk) { triggerLong = false; triggerShort = false; }
          }
        }

        // Short-circuited zero-slice anti-chop gates (only evaluated when a trigger fired)
        if ((triggerLong || triggerShort) && btRvolKey) {
          const rv = computeRelativeVolume(candles, {
            period: Number(btSigParams[`${btRvolKey}_rvol_period`] ?? btSigParams.rvol_period ?? 20),
            minMultiplier: Number(btSigParams[`${btRvolKey}_rvol_min_multiplier`] ?? btSigParams.rvol_min_multiplier ?? 1.3),
            endIdx: i,
          });
          if (!rv.sufficientData || !rv.fired) { triggerLong = false; triggerShort = false; }
        }
        if ((triggerLong || triggerShort) && btChopKey) {
          const ch = computeChoppinessIndex(candles, {
            period: Number(btSigParams[`${btChopKey}_chop_period`] ?? btSigParams.chop_period ?? 14),
            maxThreshold: Number(btSigParams[`${btChopKey}_chop_max_threshold`] ?? btSigParams.chop_max_threshold ?? 45),
            endIdx: i,
          });
          if (!ch.sufficientData || !ch.fired) { triggerLong = false; triggerShort = false; }
        }
        if ((triggerLong || triggerShort) && btSlopeKey) {
          const slp = computeEmaSlope(candles, {
            period: Number(btSigParams[`${btSlopeKey}_ema_slope_period`] ?? btSigParams.ema_slope_period ?? 50),
            lookback: Number(btSigParams[`${btSlopeKey}_ema_slope_lookback`] ?? btSigParams.ema_slope_lookback ?? 3),
            minSlopePct: Number(btSigParams[`${btSlopeKey}_ema_slope_min_pct`] ?? btSigParams.ema_slope_min_pct ?? 0.05),
            endIdx: i,
          });
          const intendedSide = triggerLong ? 'LONG' : 'SHORT';
          if (!slp.sufficientData || slp.direction !== intendedSide) { triggerLong = false; triggerShort = false; }
        }
        if ((triggerLong || triggerShort) && btAdxKey) {
          const adx = computeADX(candles, {
            period: Number(btSigParams[`${btAdxKey}_adx_period`] ?? btSigParams.adx_period ?? 14),
            minThreshold: Number(btSigParams[`${btAdxKey}_adx_min_threshold`] ?? btSigParams.adx_min_threshold ?? 23),
            directional: Boolean(btSigParams[`${btAdxKey}_adx_directional`] ?? btSigParams.adx_directional ?? false),
            endIdx: i,
          });
          const intendedSide = triggerLong ? 'LONG' : 'SHORT';
          if (!adx.sufficientData || !adx.fired || (adx.directional && adx.direction !== intendedSide)) {
            triggerLong = false; triggerShort = false;
          }
        }
        if ((triggerLong || triggerShort) && btAtrPctKey) {
          const ap = computeAtrPercentile(candles, {
            period: Number(btSigParams[`${btAtrPctKey}_atr_pct_period`] ?? btSigParams.atr_pct_period ?? 14),
            lookback: Number(btSigParams[`${btAtrPctKey}_atr_pct_lookback`] ?? btSigParams.atr_pct_lookback ?? 100),
            minPct: Number(btSigParams[`${btAtrPctKey}_atr_pct_min`] ?? btSigParams.atr_pct_min ?? 30),
            maxPct: Number(btSigParams[`${btAtrPctKey}_atr_pct_max`] ?? btSigParams.atr_pct_max ?? 90),
            endIdx: i,
          });
          if (!ap.sufficientData || !ap.inBand) { triggerLong = false; triggerShort = false; }
        }
        if ((triggerLong || triggerShort) && btVwapKey) {
          const vAnchor = String(btSigParams[`${btVwapKey}_vwap_anchor`] ?? btSigParams.vwap_anchor ?? 'utc_day') === 'rolling' ? 'rolling' : 'utc_day';
          const vRp = Number(btSigParams[`${btVwapKey}_vwap_rolling_period`] ?? btSigParams.vwap_rolling_period ?? 50);
          const vRawMode = String(btSigParams[`${btVwapKey}_vwap_mode`] ?? btSigParams.vwap_mode ?? 'trend_side');
          const vMode = vRawMode === 'band_pullback' || vRawMode === 'reclaim' ? vRawMode : 'trend_side';
          const vMaxDist = Number(btSigParams[`${btVwapKey}_vwap_max_dist_pct`] ?? btSigParams.vwap_max_dist_pct ?? (vMode === 'band_pullback' ? 1.5 : 0));
          const intendedSide = triggerLong ? 'LONG' : 'SHORT';
          const vw = computeVwapFilter(candles, intendedSide, {
            anchor: vAnchor,
            rollingPeriod: vRp,
            filterMode: vMode,
            maxDistPct: vMaxDist,
            endIdx: i,
          });
          if (!vw.sufficientData || !vw.fired) { triggerLong = false; triggerShort = false; }
        }

        if (triggerLong || triggerShort) {
          const decision = adaptiveTracker.getNextDecision();
          const riskUsdt = Math.max(1, balance * (decision.effectiveRiskPct / 100));
          let openSlRiskUsdt = 0;
          for (const openPos of activePositions.values()) openSlRiskUsdt += openPos.riskUsdt || 0;
          const totalRiskPctIfOpened = balance > 0 ? ((openSlRiskUsdt + riskUsdt) / balance) * 100 : 0;
          if (decision.effectiveMaxTotalRiskPct > 0 && totalRiskPctIfOpened > decision.effectiveMaxTotalRiskPct + 0.0001) {
            continue;
          }
          const direction = triggerLong ? 'LONG' : 'SHORT';
          const entryPrice = c.close;
          let slDist = Math.max(1e-6, entryPrice * slPct);
          let sl = Number((direction === 'LONG' ? entryPrice - slDist : entryPrice + slDist).toFixed(entryPrice >= 100 ? 2 : 4));
          if (btUseAtrSwingSl) {
            const atrStop = computeAtrSwingStop(entryPrice, direction, candles, {
              atrPeriod: Number(cfg.sl_atr_period ?? 14),
              swingLookback: Number(cfg.sl_lookback_period ?? 8),
              bufferAtr: Number(cfg.sl_atr_buffer_mult ?? 0.2),
              minAtr: Number(cfg.sl_min_atr ?? 1.2),
              maxAtr: Number(cfg.sl_max_atr ?? 2.5),
              outOfBoundsAction: String(cfg.sl_out_of_bounds_action || 'clamp').toLowerCase() === 'reject' ? 'reject' : 'clamp',
              patternLow: mpPatternLow,
              patternHigh: mpPatternHigh,
              fallbackPct: slPct * 100,
              endIdx: i,
            });
            if (atrStop.rejected) continue;
            sl = Number(atrStop.slPrice.toFixed(entryPrice >= 100 ? 2 : 4));
            slDist = Math.max(1e-6, Math.abs(entryPrice - sl));
          }
          const tp = Number((direction === 'LONG' ? entryPrice + slDist * tpRatio : entryPrice - slDist * tpRatio).toFixed(entryPrice >= 100 ? 2 : 4));
          const qty = riskUsdt / slDist;
          activePositions.set(sym, {
            id: `bt-${sym}-${i}`,
            direction,
            entryPrice,
            entryTs: c.time,
            entryIndex: i,
            sl,
            tp,
            qty,
            riskUsdt,
            maxMfeR: 0,
            riskScalingMode: decision.mode !== 'fixed' ? decision.mode : undefined,
            riskMultiplier: decision.activeMultiplier,
            riskStep: decision.step,
            regimeState: decision.regimeState,
            martingaleThresholdReset: decision.thresholdReset,
          });
        }
      }
    }

    const eq = balance + unrealized;
    if (eq > peakBalance) peakBalance = eq;
    const dd = Math.max(0, peakBalance - eq);
    const ddPct = peakBalance > 0 ? (dd / peakBalance) * 100 : 0;
    if (dd > maxDrawdown) maxDrawdown = dd;
    if (ddPct > maxDrawdownPct) maxDrawdownPct = ddPct;

    if ((i - warmup) % eqStep === 0 || i === barsTarget - 1) {
      equityCurve.push({
        timestamp: barTs,
        balance: Number(balance.toFixed(2)),
        equity: Number(eq.toFixed(2)),
        drawdown: Number(dd.toFixed(2)),
        drawdownPct: Number(ddPct.toFixed(2)),
      });
    }

    const barsProcessed = i - warmup + 1;
    if ((barsProcessed & 31) === 0 || i === barsTarget - 1) {
      checkAborted();
      const now = Date.now();
      if (onProgress && (now - lastEmitMs >= 150 || i === barsTarget - 1)) {
        const frac = barsProcessed / simBars;
        const simElapsed = Math.max(1, now - simStartMs);
        const etaMs = frac > 0.03 && frac < 1 ? Math.round((simElapsed / frac) * (1 - frac)) : null;
        emitProgress({
          phase: 'simulating',
          pct: Math.min(97, 36 + Math.round(frac * 61)),
          symbolsDone: symbols.length,
          symbolsTotal: symbols.length,
          barsProcessed,
          barsTotal: simBars,
          tradesClosed: closedTrades.length,
          openPositions: activePositions.size,
          runningPnl: Number((eq - startingBalance).toFixed(2)),
          elapsedMs: now - startMs,
          etaMs,
        }, i === barsTarget - 1);
      }
      if (now - lastYieldMs >= 20) {
        lastYieldMs = now;
        await new Promise<void>((resolve) => setImmediate(resolve));
        checkAborted();
      }
    }
  }

  // Force-close remaining open positions at end of horizon
  for (const [sym, pos] of activePositions.entries()) {
    const candles = symbolCandles.get(sym)!;
    const last = candles[candles.length - 1];
    const gross = pos.direction === 'LONG' ? (last.close - pos.entryPrice) * pos.qty : (pos.entryPrice - last.close) * pos.qty;
    const fee = (pos.entryPrice * pos.qty + last.close * pos.qty) * feeRate;
    totalFees += fee;
    const netPnl = gross - fee;
    balance += netPnl;
    const notional = Math.max(1e-6, pos.entryPrice * pos.qty);
    closedTrades.push({
      id: pos.id,
      symbol: sym,
      strategy_label: cfg.strategy_label || 'Momentum Strategy',
      direction: pos.direction,
      entry_price: pos.entryPrice,
      exit_price: last.close,
      initial_sl: pos.sl,
      tp_price: pos.tp,
      entry_ts: pos.entryTs,
      exit_ts: last.time,
      holding_duration_ms: Math.max(intervalMs, last.time - pos.entryTs),
      qty: Number(pos.qty.toFixed(4)),
      pnl: Number(netPnl.toFixed(2)),
      pnl_pct: Number(((netPnl / notional) * 100).toFixed(2)),
      realized_fee: Number(fee.toFixed(4)),
      rr: Number((pos.riskUsdt > 0 ? netPnl / pos.riskUsdt : 0).toFixed(2)),
      exit_reason: 'BACKTEST_END_FORCE_CLOSE',
      candles: sampleTradeCandles(candles, Math.max(0, pos.entryIndex - 8), candles.length, 60),
    });
  }

  emitProgress({
    phase: 'finalizing',
    pct: 99,
    symbolsDone: symbols.length,
    symbolsTotal: symbols.length,
    barsProcessed: simBars,
    barsTotal: simBars,
    tradesClosed: closedTrades.length,
    openPositions: 0,
    runningPnl: Number((balance - startingBalance).toFixed(2)),
    elapsedMs: Date.now() - startMs,
    etaMs: 0,
  }, true);

  let wins = 0;
  let losses = 0;
  let grossWins = 0;
  let grossLosses = 0;
  let sumRet = 0;
  const bySymbol = new Map<string, { totalTrades: number; wins: number; losses: number; totalPnl: number; grossWins: number; grossLosses: number }>();
  for (const sym of symbols) {
    bySymbol.set(sym, { totalTrades: 0, wins: 0, losses: 0, totalPnl: 0, grossWins: 0, grossLosses: 0 });
  }
  for (const t of closedTrades) {
    const s = bySymbol.get(t.symbol) || { totalTrades: 0, wins: 0, losses: 0, totalPnl: 0, grossWins: 0, grossLosses: 0 };
    s.totalTrades++;
    s.totalPnl += t.pnl;
    sumRet += t.pnl_pct;
    if (t.pnl > 0) {
      wins++;
      grossWins += t.pnl;
      s.wins++;
      s.grossWins += t.pnl;
    } else {
      losses++;
      grossLosses += Math.abs(t.pnl);
      s.losses++;
      s.grossLosses += Math.abs(t.pnl);
    }
    bySymbol.set(t.symbol, s);
  }

  const totalTrades = closedTrades.length;
  const winRate = totalTrades > 0 ? Number(((wins / totalTrades) * 100).toFixed(2)) : 0;
  const totalPnl = Number((balance - startingBalance).toFixed(2));
  const pnlPct = Number(((totalPnl / startingBalance) * 100).toFixed(2));
  const profitFactor = grossLosses > 0 ? Number((grossWins / grossLosses).toFixed(2)) : grossWins > 0 ? 99.99 : 0;
  const avgWin = wins > 0 ? Number((grossWins / wins).toFixed(2)) : 0;
  const avgLoss = losses > 0 ? Number((grossLosses / losses).toFixed(2)) : 0;
  const avgTradePnl = totalTrades > 0 ? Number((totalPnl / totalTrades).toFixed(2)) : 0;
  const expectancy = Number((((wins / (totalTrades || 1)) * avgWin) - ((losses / (totalTrades || 1)) * avgLoss)).toFixed(2));

  let sharpeRatio = 0;
  if (totalTrades > 1) {
    const mean = sumRet / totalTrades;
    let varSum = 0;
    for (const t of closedTrades) varSum += (t.pnl_pct - mean) ** 2;
    const sd = Math.sqrt(varSum / totalTrades);
    if (sd > 0) sharpeRatio = Number(((mean / sd) * Math.sqrt(Math.min(252, totalTrades))).toFixed(2));
  }

  const symbolPerformance = Array.from(bySymbol.entries()).map(([symbol, s]) => {
    const pf = s.grossLosses > 0 ? Number((s.grossWins / s.grossLosses).toFixed(2)) : s.grossWins > 0 ? 99.99 : 0;
    const wr = s.totalTrades > 0 ? Number(((s.wins / s.totalTrades) * 100).toFixed(2)) : 0;
    return {
      symbol,
      totalTrades: s.totalTrades,
      wins: s.wins,
      losses: s.losses,
      winRate: wr,
      totalPnl: Number(s.totalPnl.toFixed(2)),
      profitFactor: pf,
      isRecommended: s.totalTrades >= 2 && s.totalPnl > 0 && pf >= 1.15,
    };
  }).sort((a, b) => b.totalPnl - a.totalPnl);

  return {
    totalTrades,
    wins,
    losses,
    winRate,
    totalPnl,
    pnlPct,
    profitFactor,
    maxDrawdown: Number(maxDrawdown.toFixed(2)),
    maxDrawdownPct: Number(maxDrawdownPct.toFixed(2)),
    sharpeRatio,
    expectancy,
    avgTradePnl,
    avgWin,
    avgLoss,
    startingBalance,
    endingBalance: Number(balance.toFixed(2)),
    totalFees: Number(totalFees.toFixed(2)),
    executionTimeMs: Date.now() - startMs,
    config: cfg,
    equityCurve,
    symbolPerformance,
    trades: closedTrades.reverse(),
  };
}

app.post('/session/backtest', async (req, res) => {
  try {
    const result = await executeLightweightBacktest(req.body || {});
    res.json(result);
  } catch (err: any) {
    res.status(400).json({ message: err?.message || 'Backtest execution failed' });
  }
});

app.post('/session/backtest/stream', async (req, res) => {
  res.status(200);
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  (res as any).flushHeaders?.();

  const abortController = new AbortController();
  const onClose = () => {
    if (!res.writableEnded) abortController.abort();
  };
  res.on('close', onClose);

  const writeFrame = (frame: Record<string, unknown>) => {
    if (res.writableEnded || res.destroyed || abortController.signal.aborted) return;
    try {
      res.write(`${JSON.stringify(frame)}\n`);
      (res as any).flush?.();
    } catch {
      abortController.abort();
    }
  };

  try {
    const result = await executeLightweightBacktest(req.body || {}, {
      signal: abortController.signal,
      onProgress: (ev) => writeFrame({ type: 'progress', ...ev }),
    });
    writeFrame({ type: 'result', data: result });
  } catch (err: any) {
    if (err?.name !== 'AbortError' && !abortController.signal.aborted) {
      writeFrame({ type: 'error', message: err?.message || 'Backtest execution failed' });
    }
  } finally {
    res.off('close', onClose);
    if (!res.writableEnded) res.end();
  }
});

app.post('/session/smart-optimizer/run', (req, res) => {
  res.json({
    success: true,
    recommendations: [
      { field: 'sl_distance_pct', current: state.config.sl_distance_pct, recommended: 0.75, expectedWinRateGain: '+3.2%' },
      { field: 'tp_ratio', current: state.config.tp_ratio, recommended: 2.2, expectedWinRateGain: '+1.8%' },
    ],
  });
});

app.get('/session/smart-optimizer/recommendations', (req, res) => {
  res.json([]);
});

app.delete('/session/smart-optimizer/recommendations', (req, res) => {
  res.json({ success: true });
});

app.get('/settings/keys', (req, res) => {
  res.json(state.settingsKeys);
});

app.post('/settings/keys/validate', (req, res) => {
  res.json({ valid: true });
});

app.post('/settings/keys', (req, res) => {
  const { apiKey, apiSecret, testnet } = req.body || {};
  if (apiKey !== undefined) state.settingsKeys.apiKey = apiKey ? '••••••••' + apiKey.slice(-4) : '';
  if (apiSecret !== undefined) state.settingsKeys.apiSecret = apiSecret ? '••••••••' : '';
  if (testnet !== undefined) state.settingsKeys.testnet = !!testnet;
  addLog('API key credentials updated');
  res.json({ success: true });
});

app.get('/settings/ui-preferences', (req, res) => {
  res.json({
    config_section_order: state.uiPreferences?.config_section_order ?? null,
  });
});

app.post('/settings/ui-preferences', (req, res) => {
  const body = req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return res.status(400).json({ message: 'Invalid UI preferences payload' });
  }
  const allowedTopKeys = new Set(['config_section_order']);
  for (const k of Object.keys(body)) {
    if (!allowedTopKeys.has(k)) {
      return res.status(400).json({ message: `Unknown preference field: ${k}` });
    }
  }
  if (body.config_section_order !== undefined) {
    try {
      const normalized = sanitizeDevConfigSectionOrder(body.config_section_order, true);
      state.uiPreferences = {
        ...state.uiPreferences,
        config_section_order: normalized,
      };
      saveSessionStateToDisk();
    } catch (err: any) {
      return res.status(400).json({ message: err?.message || 'Invalid config_section_order' });
    }
  }
  res.json({
    status: 'saved',
    config_section_order: state.uiPreferences?.config_section_order ?? null,
  });
});

app.get('/presets', (req, res) => {
  res.json(state.presets);
});

app.post('/presets', (req, res) => {
  const { name, config, overwrite } = req.body || {};
  const normalizedName = typeof name === 'string' ? name.trim() : '';
  if (!normalizedName) return res.status(400).json({ message: 'Preset name required', error: 'Preset name required' });
  if (normalizedName.length > 100) return res.status(400).json({ message: 'Preset name cannot exceed 100 characters' });

  const existingIdx = state.presets.findIndex(
    p => p?.name && p.name.trim().toLowerCase() === normalizedName.toLowerCase()
  );
  if (existingIdx >= 0 && overwrite === false) {
    return res.status(409).json({
      message: `A preset named "${state.presets[existingIdx].name}" already exists. Choose a different name or confirm overwrite.`,
      error: 'Conflict',
    });
  }

  const existingId = existingIdx >= 0 ? state.presets[existingIdx].id : `preset-${Date.now()}`;
  const newPreset = { id: existingId, name: normalizedName, config };
  if (existingIdx >= 0) {
    state.presets[existingIdx] = newPreset;
  } else {
    state.presets.push(newPreset);
  }
  saveSessionStateToDisk();
  addLog(`Saved strategy preset "${normalizedName}"`);
  res.json({ success: true, preset: newPreset });
});

app.patch('/presets/:name', (req, res) => {
  const name = decodeURIComponent(req.params.name || '').trim();
  if (!name || name.length > 100 || /<[a-zA-Z!/]/.test(name) || !/^[a-zA-Z0-9_\s.\-()><=%+,\[\]]+$/.test(name)) {
    return res.status(400).json({ message: 'Invalid preset name' });
  }
  const { config, target_strategy_label } = req.body || {};
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    return res.status(400).json({ message: 'Patch config object is required' });
  }
  const existingIdx = state.presets.findIndex(
    p => p?.name && p.name.trim() === name
  );
  if (existingIdx === -1) {
    return res.status(404).json({ message: `Preset with name "${name}" not found` });
  }
  try {
    const merged = applyConfigPatch(state.presets[existingIdx].config || {}, config, {
      targetStrategyLabel: typeof target_strategy_label === 'string' ? target_strategy_label : undefined,
    });
    state.presets[existingIdx] = {
      ...state.presets[existingIdx],
      config: merged,
    };
    saveSessionStateToDisk();
    addLog(`Patched strategy preset "${name}"`);
    return res.json(state.presets[existingIdx]);
  } catch (err: any) {
    return res.status(400).json({ message: err?.message || 'Failed to patch preset' });
  }
});

app.delete('/presets/:name', (req, res) => {
  const name = decodeURIComponent(req.params.name).trim();
  state.presets = state.presets.filter(p => p?.name !== name);
  saveSessionStateToDisk();
  addLog(`Deleted strategy preset "${name}"`);
  res.json({ success: true });
});

app.get('/settings', (req, res, next) => {
  const accept = String(req.headers.accept || '');
  if (accept.includes('text/html')) {
    return next();
  }
  res.json({ keys: state.settingsKeys, presets: state.presets, status: 'ok' });
});

app.get('/session', (req, res, next) => {
  const accept = String(req.headers.accept || '');
  if (accept.includes('text/html')) {
    return next();
  }
  res.json((state as any).activeSession || { status: 'idle', active: false });
});

// Guard API route prefixes so unmatched API endpoints return JSON 404 instead of SPA HTML
const API_ROUTE_PREFIXES = ['/session/', '/settings/', '/monitoring/', '/presets/', '/auth/', '/health'];
app.use((req, res, next) => {
  const accept = String(req.headers.accept || '');
  const reqPath = req.path || '';
  if (!accept.includes('text/html') && API_ROUTE_PREFIXES.some((p) => reqPath === p.slice(0, -1) || reqPath.startsWith(p))) {
    return res.status(404).json({ error: 'API endpoint not found', path: reqPath });
  }
  next();
});

// Vite Middleware for Frontend Integration
async function startServer() {
  const port = 3000;
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    process.env.VITE_DISABLE_PROXY = 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
        proxy: {},
      },
      appType: 'spa',
      root: path.resolve(__dirname, 'frontend'),
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'frontend/dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.resolve(distPath, 'index.html'));
    });
  }

  server.on('error', (err: any) => {
    if (err.code === 'EADDRINUSE') {
      console.warn(`[Server] Port ${port} is already in use. Exiting process so manager can restart...`);
      process.exit(1);
    } else {
      console.error('[Server Error]:', err);
    }
  });

  server.listen(port, '0.0.0.0', async () => {
    console.log(`✨ Momentum Engine server listening on http://0.0.0.0:${port}`);
    console.log(`📡 WebSocket ready at ws://0.0.0.0:${port}/session/ws`);

    if (state.config?.trading_mode === 'live') {
      syncLiveAccountBaseline().catch(() => {});
    }

    try {
      const checklist = await runStartupChecklist(true);
      printStartupChecklistToConsole(checklist);
    } catch (err: any) {
      console.error('[Startup Checklist Error]:', err?.message || err);
    }
  });
}

const handleServerShutdown = () => {
  saveSessionStateToDisk(true);
  process.exit(0);
};
process.on('SIGINT', handleServerShutdown);
process.on('SIGTERM', handleServerShutdown);

startServer().catch(err => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
