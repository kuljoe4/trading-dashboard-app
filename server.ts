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
import { pickBestRotationCandidate } from './frontend/src/utils/htfEmaCross.js';
import { applyConfigPatch } from './frontend/src/utils/configPatch.js';
import { computeMACD, detectMacdDivConvPattern } from './frontend/src/utils/candlestickIndicators.js';
import { AdaptiveRiskTracker, evaluateAdaptiveRiskFromHistory } from './backend/node/src/engine/adaptive-risk.util';
import { evaluateMfeTimeStop, intervalStringToMs } from './backend/node/src/engine/regime-pullback.util';
import {
  PriceInfo,
  SYMBOLS,
  SERVER_KLINE_INTERVAL_MS,
  deepMergeConfig,
  createInitialPricesMap,
  resolveCfgSignalParam,
  computeSlForCandidate,
  buildServerKlines as buildServerKlinesHelper,
  getCachedServerMtfMatrix as getCachedServerMtfMatrixHelper,
  getCachedServerHtfCross as getCachedServerHtfCrossHelper,
} from './dev-server/market-math';
import { getScannerOpportunities as getScannerOpportunitiesHelper } from './dev-server/scanner';
import {
  getBinanceHealthStatus as getBinanceHealthStatusHelper,
  runStartupChecklist as runStartupChecklistHelper,
  printStartupChecklistToConsole as printStartupChecklistToConsoleHelper,
  computeSessionAnalytics as computeSessionAnalyticsHelper,
} from './dev-server/diagnostics';
import { executeLightweightBacktest as executeLightweightBacktestHelper } from './dev-server/backtest';
import { runBnfUniverseScan } from './dev-server/bnf-universe';
import { fetchLiveBnfCryptoScan } from './backend/node/src/engine/bnf-live-scanner.util';
import { BnfMarketRegime, BnfVolatilityTier } from './backend/node/src/engine/bnf-mean-reversion.util';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const SESSION_STATE_FILE = path.join(__dirname, '.session-state.json');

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
  const MAX_COMPRESS_BYTES = 10 * 1024 * 1024;
  const chunks: Buffer[] = [];
  let bufferedBytes = 0;
  let bypassed = false;

  const isDefinitelyNonCompressible = () => {
    if (res.getHeader('Content-Encoding')) return true;
    const ct = String(res.getHeader('Content-Type') || '').toLowerCase();
    if (!ct) return false;
    if (
      ct.includes('event-stream') ||
      ct.includes('ndjson') ||
      ct.includes('octet-stream') ||
      ct.startsWith('video/') ||
      ct.startsWith('audio/') ||
      ct.startsWith('font/') ||
      (ct.startsWith('image/') && !ct.includes('svg+xml'))
    ) {
      return true;
    }
    return false;
  };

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

  const flushBypass = () => {
    bypassed = true;
    if (chunks.length > 0) {
      const prior = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks);
      chunks.length = 0;
      bufferedBytes = 0;
      origWrite(prior);
    }
  };

  (res as any).write = function (chunk: any, encoding?: any, cb?: any) {
    if (res.destroyed || res.writableEnded) return false;
    if (bypassed) return origWrite(chunk, encoding, cb);
    if (res.headersSent || res.statusCode === 204 || res.statusCode === 304 || isDefinitelyNonCompressible()) {
      flushBypass();
      return origWrite(chunk, encoding, cb);
    }
    if (chunk !== undefined && chunk !== null) {
      const buf = Buffer.isBuffer(chunk)
        ? chunk
        : Buffer.from(chunk, typeof encoding === 'string' ? (encoding as BufferEncoding) : 'utf8');
      if (bufferedBytes + buf.length > MAX_COMPRESS_BYTES) {
        flushBypass();
        return origWrite(buf, typeof encoding === 'function' ? encoding : cb);
      }
      chunks.push(buf);
      bufferedBytes += buf.length;
    }
    if (typeof encoding === 'function') encoding();
    else if (typeof cb === 'function') cb();
    return true;
  };

  (res as any).end = function (chunk?: any, encoding?: any, cb?: any) {
    if (res.destroyed || res.writableEnded) return res;
    if (bypassed) return origEnd(chunk, encoding, cb);
    if (chunk !== undefined && chunk !== null && typeof chunk !== 'function') {
      const buf = Buffer.isBuffer(chunk)
        ? chunk
        : Buffer.from(chunk, typeof encoding === 'string' ? (encoding as BufferEncoding) : 'utf8');
      chunks.push(buf);
      bufferedBytes += buf.length;
    }
    const callback = typeof chunk === 'function' ? chunk : typeof encoding === 'function' ? encoding : cb;
    const body = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks);
    chunks.length = 0;
    bufferedBytes = 0;

    if (
      res.headersSent ||
      res.statusCode === 204 ||
      res.statusCode === 304 ||
      body.length < 1024 ||
      body.length > MAX_COMPRESS_BYTES ||
      !isCompressible()
    ) {
      bypassed = true;
      return origEnd(body, callback);
    }

    zlib.gzip(body, { level: 6 }, (err, compressed) => {
      bypassed = true;
      if (res.destroyed || res.writableEnded) return;
      if (err || res.headersSent) {
        try {
          origEnd(body, callback);
        } catch {
          // Ignore closed socket errors
        }
        return;
      }
      try {
        res.removeHeader('Content-Length');
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Content-Length', String(compressed.length));
        const existingVary = res.getHeader('Vary');
        if (!existingVary) {
          res.setHeader('Vary', 'Accept-Encoding');
        } else if (!String(existingVary).toLowerCase().includes('accept-encoding')) {
          res.setHeader('Vary', `${existingVary}, Accept-Encoding`);
        }
        origEnd(compressed, callback);
      } catch {
        try {
          if (!res.destroyed && !res.writableEnded) origEnd(body, callback);
        } catch {
          // Ignore closed socket errors
        }
      }
    });
    return res;
  };

  next();
});

// Trading state
const now = Date.now();
const candleIntervalMs = 5 * 60 * 1000;
const prices: Map<string, PriceInfo> = createInitialPricesMap(now);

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
  ] as any[],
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
  } as Record<string, any>,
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
    {
      id: 'quant-nb-base',
      name: 'Quant Noise-Band Breakout (2.7% SL)',
      config: {
        strategy_label: 'Quant Noise-Band Breakout (2.7% SL)',
        scan_interval: '15m',
        scan_lookback: 3,
        scan_pct_threshold: 2,
        scan_min_volume_usdt: 500000,
        global_scanner_enabled: true,
        entry_side: 'both',
        enabled_signals: ['noise_band', 'relative_volume', 'adx'],
        signal_logic: 'all',
        signal_timeframes: { adx: '1h', noise_band: '15m', relative_volume: '15m' },
        signal_params: {
          adx_mode: 'completed',
          rvol_mode: 'completed',
          adx_period: 14,
          rvol_period: 20,
          adx_directional: true,
          noise_band_mode: 'close_break',
          adx_min_threshold: 22,
          noise_band_anchor: 'day_open',
          noise_band_lookback: 14,
          rvol_min_multiplier: 1.3,
          noise_band_multiplier: 1.1,
          noise_band_vol_method: 'avg_abs_move',
          noise_band_max_expansion_pct: 0,
        },
        sl_type: 'pct',
        sl_distance_pct: 2.7,
        sl_min_pct: 0.3,
        sl_max_pct: 3,
        sl_out_of_bounds_action: 'clamp',
        tp_mode: 'exp_rr_seq',
        tp_ratio: 2,
        live_rr_sequence: [0.55, 1, 1.8],
        exit_rr_sequence: [0.15, 0.55, 1.15],
        trailing_stop_enabled: false,
        trailing_stop_type: 'pct',
        trailing_stop_distance_pct: 1,
        trailing_stop_rr: 1,
        trailing_activation_rr: 0,
        exit_signals: [],
        exit_signal_logic: 'any',
        time_stop_enabled: true,
        time_stop_candles: 16,
        time_stop_min_mfe_r: 0.35,
        risk_pct_per_trade: 1,
        risk_scaling_mode: 'fixed',
        max_open_trades: 4,
        max_open_trades_per_symbol: 1,
        max_total_risk_pct: 5,
        total_sl_guard_usdt: 200,
        anti_whipsaw_candle_delay: 2,
        backtest_config: {
          days: 60,
          starting_balance: 10000,
          scan_interval: '15m',
          use_global_scanner: false,
          symbols: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'SUIUSDT', 'DOGEUSDT', 'AVAXUSDT'],
        },
      },
    },
    {
      id: 'quant-nb-rr-trail',
      name: 'Quant Noise-Band Breakout - RR Trail 1.8R',
      config: {
        strategy_label: 'Quant Noise-Band Breakout - RR Trail 1.8R',
        scan_interval: '15m',
        scan_lookback: 3,
        scan_pct_threshold: 2,
        scan_min_volume_usdt: 500000,
        global_scanner_enabled: true,
        entry_side: 'both',
        enabled_signals: ['noise_band', 'relative_volume', 'adx'],
        signal_logic: 'all',
        signal_timeframes: { adx: '1h', noise_band: '15m', relative_volume: '15m' },
        signal_params: {
          adx_mode: 'completed',
          rvol_mode: 'completed',
          adx_period: 14,
          rvol_period: 20,
          adx_directional: true,
          noise_band_mode: 'close_break',
          adx_min_threshold: 22,
          noise_band_anchor: 'day_open',
          noise_band_lookback: 14,
          rvol_min_multiplier: 1.3,
          noise_band_multiplier: 1.1,
          noise_band_vol_method: 'avg_abs_move',
          noise_band_max_expansion_pct: 0,
        },
        sl_type: 'pct',
        sl_distance_pct: 2.7,
        sl_min_pct: 0.3,
        sl_max_pct: 3,
        sl_out_of_bounds_action: 'clamp',
        tp_mode: 'exp_rr_seq',
        tp_ratio: 2,
        live_rr_sequence: [0.55, 1, 1.8],
        exit_rr_sequence: [0.15, 0.55, 1.15],
        trailing_stop_enabled: true,
        trailing_stop_type: 'rr',
        trailing_stop_distance_pct: 1,
        trailing_stop_rr: 1.8,
        trailing_activation_rr: 1.8,
        exit_signals: [],
        exit_signal_logic: 'any',
        time_stop_enabled: true,
        time_stop_candles: 16,
        time_stop_min_mfe_r: 0.35,
        risk_pct_per_trade: 1,
        risk_scaling_mode: 'fixed',
        max_open_trades: 4,
        max_open_trades_per_symbol: 1,
        max_total_risk_pct: 5,
        total_sl_guard_usdt: 200,
        anti_whipsaw_candle_delay: 2,
        backtest_config: {
          days: 60,
          starting_balance: 10000,
          scan_interval: '15m',
          use_global_scanner: false,
          symbols: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'SUIUSDT', 'DOGEUSDT', 'AVAXUSDT'],
        },
      },
    },
    {
      id: 'quant-nb-trail-ts32',
      name: 'Quant Noise-Band Breakout - Trail + Loose TS 32b',
      config: {
        strategy_label: 'Quant Noise-Band Breakout - Trail + Loose TS 32b',
        scan_interval: '15m',
        scan_lookback: 3,
        scan_pct_threshold: 2,
        scan_min_volume_usdt: 500000,
        global_scanner_enabled: true,
        entry_side: 'both',
        enabled_signals: ['noise_band', 'relative_volume', 'adx'],
        signal_logic: 'all',
        signal_timeframes: { adx: '1h', noise_band: '15m', relative_volume: '15m' },
        signal_params: {
          adx_mode: 'completed',
          rvol_mode: 'completed',
          adx_period: 14,
          rvol_period: 20,
          adx_directional: true,
          noise_band_mode: 'close_break',
          adx_min_threshold: 22,
          noise_band_anchor: 'day_open',
          noise_band_lookback: 14,
          rvol_min_multiplier: 1.3,
          noise_band_multiplier: 1.1,
          noise_band_vol_method: 'avg_abs_move',
          noise_band_max_expansion_pct: 0,
        },
        sl_type: 'pct',
        sl_distance_pct: 2.7,
        sl_min_pct: 0.3,
        sl_max_pct: 3,
        sl_out_of_bounds_action: 'clamp',
        tp_mode: 'exp_rr_seq',
        tp_ratio: 2,
        live_rr_sequence: [0.55, 1, 1.8],
        exit_rr_sequence: [0.15, 0.55, 1.15],
        trailing_stop_enabled: true,
        trailing_stop_type: 'rr',
        trailing_stop_distance_pct: 1,
        trailing_stop_rr: 1.8,
        trailing_activation_rr: 1.8,
        exit_signals: [],
        exit_signal_logic: 'any',
        time_stop_enabled: true,
        time_stop_candles: 32,
        time_stop_min_mfe_r: 0.2,
        risk_pct_per_trade: 1,
        risk_scaling_mode: 'fixed',
        max_open_trades: 4,
        max_open_trades_per_symbol: 1,
        max_total_risk_pct: 5,
        total_sl_guard_usdt: 200,
        anti_whipsaw_candle_delay: 2,
        backtest_config: {
          days: 60,
          starting_balance: 10000,
          scan_interval: '15m',
          use_global_scanner: false,
          symbols: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'SUIUSDT', 'DOGEUSDT', 'AVAXUSDT'],
        },
      },
    },
    {
      id: 'quant-nb-full-fix',
      name: 'Quant Noise-Band Breakout - Full Fix (400 Guard)',
      config: {
        strategy_label: 'Quant Noise-Band Breakout - Full Fix (400 Guard)',
        scan_interval: '15m',
        scan_lookback: 3,
        scan_pct_threshold: 2,
        scan_min_volume_usdt: 500000,
        global_scanner_enabled: true,
        entry_side: 'both',
        enabled_signals: ['noise_band', 'relative_volume', 'adx'],
        signal_logic: 'all',
        signal_timeframes: { adx: '1h', noise_band: '15m', relative_volume: '15m' },
        signal_params: {
          adx_mode: 'completed',
          rvol_mode: 'completed',
          adx_period: 14,
          rvol_period: 20,
          adx_directional: true,
          noise_band_mode: 'close_break',
          adx_min_threshold: 22,
          noise_band_anchor: 'day_open',
          noise_band_lookback: 14,
          rvol_min_multiplier: 1.3,
          noise_band_multiplier: 1.1,
          noise_band_vol_method: 'avg_abs_move',
          noise_band_max_expansion_pct: 200,
        },
        sl_type: 'pct',
        sl_distance_pct: 2.7,
        sl_min_pct: 0.3,
        sl_max_pct: 3,
        sl_out_of_bounds_action: 'clamp',
        tp_mode: 'exp_rr_seq',
        tp_ratio: 2,
        live_rr_sequence: [0.55, 1, 1.8],
        exit_rr_sequence: [0.15, 0.55, 1.15],
        trailing_stop_enabled: true,
        trailing_stop_type: 'rr',
        trailing_stop_distance_pct: 1,
        trailing_stop_rr: 1.8,
        trailing_activation_rr: 1.8,
        exit_signals: [],
        exit_signal_logic: 'any',
        time_stop_enabled: true,
        time_stop_candles: 32,
        time_stop_min_mfe_r: 0.2,
        risk_pct_per_trade: 1,
        risk_scaling_mode: 'fixed',
        max_open_trades: 4,
        max_open_trades_per_symbol: 1,
        max_total_risk_pct: 5,
        total_sl_guard_usdt: 400,
        anti_whipsaw_candle_delay: 2,
        backtest_config: {
          days: 60,
          starting_balance: 10000,
          scan_interval: '15m',
          use_global_scanner: true,
          symbols: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'SUIUSDT', 'DOGEUSDT', 'AVAXUSDT'],
        },
      },
    },
    {
      id: 'bnf-mean-rev-25',
      name: 'BNF Mean-Reversion (25-MA, -20%)',
      config: {
        strategy_label: 'BNF Mean-Reversion (25-MA, -20%)',
        scan_interval: '1d',
        entry_side: 'long',
        enabled_signals: ['bnf_deviation'],
        exit_signals: ['bnf_ma_exit'],
        signal_logic: 'all',
        signal_timeframes: { bnf_deviation: '1d', bnf_ma_exit: '1d' },
        signal_params: {
          bnf_ma_period: 25,
          bnf_deviation_threshold: 20,
          bnf_market_regime: 'bull',
          bnf_volatility_tier: 'mega_cap',
          bnf_use_regime_adjust: true,
          bnf_min_rvol: 1.5,
          bnf_min_wick_pct: 35,
          bnf_steady_body_max_pct: 35,
          bnf_sl_buffer_pct: 0.5,
          bnf_exit_target_dev_pct: -1.0,
          bnf_early_stall_band_pct: 3.5,
          bnf_eval_mode: 'completed',
        },
        sl_type: 'bnf_wick',
        sl_min_pct: 1.5,
        sl_max_pct: 15.0,
        sl_out_of_bounds_action: 'reject',
        tp_mode: 'fixed',
        tp_ratio: 1.6,
        risk_pct_per_trade: 1.0,
        max_open_trades: 4,
        max_total_risk_pct: 5.0,
      },
    },
    {
      id: 'bnf-bear-panic-30',
      name: 'BNF Bear Panic Deep Dive (25-MA, -30%)',
      config: {
        strategy_label: 'BNF Bear Panic Deep Dive (25-MA, -30%)',
        scan_interval: '1d',
        entry_side: 'long',
        enabled_signals: ['bnf_deviation'],
        exit_signals: ['bnf_ma_exit'],
        signal_logic: 'all',
        signal_timeframes: { bnf_deviation: '1d', bnf_ma_exit: '1d' },
        signal_params: {
          bnf_ma_period: 25,
          bnf_deviation_threshold: 20,
          bnf_market_regime: 'bear',
          bnf_volatility_tier: 'standard',
          bnf_use_regime_adjust: true,
          bnf_min_rvol: 1.8,
          bnf_min_wick_pct: 40,
          bnf_steady_body_max_pct: 30,
          bnf_sl_buffer_pct: 0.5,
          bnf_exit_target_dev_pct: -1.5,
          bnf_early_stall_band_pct: 4.0,
          bnf_eval_mode: 'completed',
        },
        sl_type: 'bnf_wick',
        sl_min_pct: 2.0,
        sl_max_pct: 18.0,
        sl_out_of_bounds_action: 'reject',
        tp_mode: 'fixed',
        tp_ratio: 2.0,
        risk_pct_per_trade: 1.0,
        max_open_trades: 3,
        max_total_risk_pct: 3.0,
      },
    },
    {
      id: 'bnf-us-swing-20',
      name: 'BNF US Swing (20-MA, -20%)',
      config: {
        strategy_label: 'BNF US Swing (20-MA, -20%)',
        scan_interval: '1d',
        entry_side: 'long',
        enabled_signals: ['bnf_deviation'],
        exit_signals: ['bnf_ma_exit'],
        signal_logic: 'all',
        signal_timeframes: { bnf_deviation: '1d', bnf_ma_exit: '1d' },
        signal_params: {
          bnf_ma_period: 20,
          bnf_deviation_threshold: 20,
          bnf_market_regime: 'bull',
          bnf_volatility_tier: 'mega_cap',
          bnf_use_regime_adjust: true,
          bnf_min_rvol: 1.5,
          bnf_min_wick_pct: 35,
          bnf_steady_body_max_pct: 35,
          bnf_sl_buffer_pct: 0.5,
          bnf_exit_target_dev_pct: 0.0,
          bnf_early_stall_band_pct: 3.0,
          bnf_eval_mode: 'completed',
        },
        sl_type: 'bnf_wick',
        sl_min_pct: 1.5,
        sl_max_pct: 12.0,
        sl_out_of_bounds_action: 'reject',
        tp_mode: 'fixed',
        tp_ratio: 1.6,
        risk_pct_per_trade: 1.0,
        max_open_trades: 4,
        max_total_risk_pct: 4.0,
      },
    },
    {
      id: 'squeeze-btc-1d-sma',
      name: 'MA-Compression Runner (1D 20/50 SMA)',
      config: {
        strategy_label: 'MA-Compression Runner (1D 20/50 SMA)',
        scan_interval: '1d',
        entry_side: 'long',
        enabled_signals: ['ma_compression'],
        exit_signals: ['ma_compression'],
        signal_logic: 'all',
        signal_timeframes: { ma_compression: '1d' },
        signal_params: {
          ma_comp_type: 'sma',
          ma_comp_fast: 20,
          ma_comp_slow: 50,
          ma_comp_box_bars: 10,
          ma_comp_max_spread_pct: 2.0,
          ma_comp_max_slope_pct: 1.5,
          ma_comp_max_prior_vol_ratio: 0.95,
          ma_comp_min_rvol: 1.4,
          ma_comp_exit_buffer_pct: 0.5,
          ma_comp_sl_buffer_pct: 0.3,
          ma_comp_eval_mode: 'completed',
        },
        sl_type: 'pct',
        sl_distance_pct: 1.5,
        sl_min_pct: 1.0,
        sl_max_pct: 6.0,
        sl_out_of_bounds_action: 'reject',
        tp_mode: 'exp_rr_seq',
        tp_ratio: 10.0,
        live_rr_sequence: [2.0, 4.0, 8.0, 15.0],
        exit_rr_sequence: [0.0, 1.5, 4.0, 8.0],
        max_fee_drag_pct: 5,
        anti_whipsaw_sl_only: true,
        anti_whipsaw_candle_delay: 2,
        risk_pct_per_trade: 0.75,
        max_open_trades: 4,
        max_total_risk_pct: 3.0,
      },
    },
    {
      id: 'squeeze-mtf-5m-ema',
      name: 'MTF Squeeze Sniper (4H Coil + 5m EMA)',
      config: {
        strategy_label: 'MTF Squeeze Sniper (4H Coil + 5m EMA)',
        scan_interval: '5m',
        entry_side: 'long',
        enabled_signals: ['ma_compression', 'ema_dual', 'relative_volume'],
        exit_signals: ['ma_compression'],
        signal_logic: 'all',
        signal_timeframes: { ma_compression: '4h', ema_dual: '5m', relative_volume: '5m' },
        signal_params: {
          ma_comp_type: 'ema',
          ma_comp_fast: 20,
          ma_comp_slow: 50,
          ma_comp_box_bars: 10,
          ma_comp_max_spread_pct: 1.8,
          ma_comp_max_slope_pct: 1.2,
          ma_comp_max_prior_vol_ratio: 0.9,
          ma_comp_min_rvol: 1.4,
          ma_comp_exit_buffer_pct: 0.4,
          ma_comp_sl_buffer_pct: 0.3,
          ma_comp_eval_mode: 'completed',
          entry_ema_fast: 9,
          entry_ema_slow: 21,
          rvol_period: 20,
          rvol_min_multiplier: 1.5,
          rvol_mode: 'completed',
        },
        sl_type: 'pct',
        sl_distance_pct: 0.9,
        sl_min_pct: 0.6,
        sl_max_pct: 2.5,
        sl_out_of_bounds_action: 'reject',
        tp_mode: 'exp_rr_seq',
        tp_ratio: 12.0,
        live_rr_sequence: [2.0, 4.0, 8.0, 16.0],
        exit_rr_sequence: [0.0, 1.5, 4.0, 9.0],
        max_fee_drag_pct: 10,
        anti_whipsaw_sl_only: true,
        anti_whipsaw_candle_delay: 3,
        time_stop_enabled: true,
        time_stop_candles: 24,
        time_stop_min_mfe_r: 0.4,
        risk_pct_per_trade: 0.5,
        max_open_trades: 4,
        max_total_risk_pct: 2.0,
      },
    },
    {
      id: 'squeeze-htf-1h-ema',
      name: 'Anti-Chop Trend Runner (1H EMA 20/50)',
      config: {
        strategy_label: 'Anti-Chop Trend Runner (1H EMA 20/50)',
        scan_interval: '1h',
        entry_side: 'both',
        enabled_signals: ['ma_compression', 'choppiness'],
        exit_signals: ['ma_compression'],
        signal_logic: 'all',
        signal_timeframes: { ma_compression: '1h', choppiness: '1h' },
        signal_params: {
          ma_comp_type: 'ema',
          ma_comp_fast: 20,
          ma_comp_slow: 50,
          ma_comp_box_bars: 10,
          ma_comp_max_spread_pct: 1.8,
          ma_comp_max_slope_pct: 1.5,
          ma_comp_max_prior_vol_ratio: 0.95,
          ma_comp_min_rvol: 1.4,
          ma_comp_exit_buffer_pct: 0.35,
          ma_comp_sl_buffer_pct: 0.3,
          ma_comp_eval_mode: 'completed',
          chop_period: 14,
          chop_max_threshold: 50,
          chop_mode: 'completed',
        },
        sl_type: 'pct',
        sl_distance_pct: 1.2,
        sl_min_pct: 0.8,
        sl_max_pct: 3.5,
        sl_out_of_bounds_action: 'reject',
        tp_mode: 'exp_rr_seq',
        tp_ratio: 8.0,
        live_rr_sequence: [1.5, 3.0, 6.0, 10.0],
        exit_rr_sequence: [0.0, 0.9, 2.5, 5.5],
        max_fee_drag_pct: 8,
        anti_whipsaw_sl_only: true,
        anti_whipsaw_candle_delay: 2,
        time_stop_enabled: true,
        time_stop_candles: 18,
        time_stop_min_mfe_r: 0.4,
        risk_pct_per_trade: 0.5,
        max_open_trades: 4,
        max_total_risk_pct: 2.0,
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

function getCachedServerMtfMatrix(candidateSymbols: string[], lookback = 36, maxPairwise = 12) {
  return getCachedServerMtfMatrixHelper(prices, candidateSymbols, lookback, maxPairwise);
}

function getCachedServerHtfCross(symbol: string, cfg?: any) {
  return getCachedServerHtfCrossHelper(prices, symbol, cfg);
}

function getScannerOpportunities(cfg?: any, reservedStaticSymbols?: Set<string>) {
  return getScannerOpportunitiesHelper(cfg, reservedStaticSymbols, {
    prices,
    stateConfig: state.config,
    activeTrades: state.activeTrades || [],
  });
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
    try {
      client.send(msg);
    } catch {
      // Ignore send errors on closing sockets
    }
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

  // Collect eligible active clients BEFORE computing variant opportunities and serializing JSON
  const activeClients: any[] = [];
  wss.clients.forEach((client: any) => {
    if (client.readyState !== WebSocket.OPEN) return;
    if (client.isActive === false) return;
    if (
      typeof client.bufferedAmount === 'number' &&
      client.bufferedAmount > DEV_EPHEMERAL_BACKPRESSURE_BYTES
    ) {
      return;
    }
    activeClients.push(client);
  });
  if (activeClients.length === 0) return;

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

  // Strip heavy ohlc_history arrays from default scanner broadcasts to match production payload pruning
  const stripOhlc = (opps: any[]) =>
    Array.isArray(opps)
      ? opps.map((o: any) => {
          if (!o || !('ohlc_history' in o)) return o;
          const { ohlc_history: _ohlc, ...rest } = o;
          return rest;
        })
      : opps;

  const prunedBaseOpps = stripOhlc(baseOpps);
  const prunedVariantData = Array.isArray(variantData)
    ? variantData.map((v: any) => ({ ...v, opportunities: stripOhlc(v.opportunities) }))
    : variantData;

  const scannerMsg = JSON.stringify({
    type: 'scanner',
    opportunities: prunedBaseOpps,
    variant_opportunities: prunedVariantData,
    ...nextDevServerStamp(),
  });

  for (const client of activeClients) {
    try {
      if (tickMsg && client.readyState === WebSocket.OPEN) {
        client.send(tickMsg);
      }
      if (client.readyState === WebSocket.OPEN) {
        client.send(scannerMsg);
      }
    } catch {
      // Ignore send errors on closing sockets
    }
  }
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

async function getBinanceHealthStatus(isFresh = false) {
  return getBinanceHealthStatusHelper(state, isFresh);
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

async function runStartupChecklist(isFresh = false) {
  return runStartupChecklistHelper({ state, prices, wss, syncLiveAccountBaseline }, isFresh);
}

function printStartupChecklistToConsole(cl: any) {
  printStartupChecklistToConsoleHelper(cl, { pricesSize: prices.size, addLog });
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
        const optionalDefaultPresets = state.presets.filter(p => {
          const id = String(p?.id || '');
          return id.startsWith('bnf-') || id.startsWith('squeeze-');
        });
        const existingIds = new Set(saved.presets.map((p: any) => p?.id));
        const missingOptional = optionalDefaultPresets.filter(p => !existingIds.has(p.id));
        state.presets = [...saved.presets, ...missingOptional];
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
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 1000) : 500;
  const includeSnapshot = req.query.includeSnapshot === 'true' || req.query.includeSnapshot === '1';
  const cursorRaw = typeof req.query.cursor === 'string' ? req.query.cursor : '';
  let cursorTs = 0;
  let cursorId = '';
  if (cursorRaw && /^\d{10,16}:[A-Za-z0-9_-]{1,64}$/.test(cursorRaw)) {
    const sep = cursorRaw.indexOf(':');
    cursorTs = Number(cursorRaw.slice(0, sep));
    cursorId = cursorRaw.slice(sep + 1);
  }

  let filtered = state.tradeHistory.filter((t: any) => t && t.status !== 'ENTRY_FAILED');
  if (sid && sid !== 'all') {
    filtered = filtered.filter((t: any) => (t.sessionId || t.session_id) === sid);
  }
  const getExitMs = (t: any) => t.exit_ts_ms ?? (t.exit_ts ? new Date(t.exit_ts).getTime() : 0);
  const sorted = [...filtered].sort((a, b) => {
    const diff = getExitMs(b) - getExitMs(a);
    if (diff !== 0) return diff;
    return String(b.id || '').localeCompare(String(a.id || ''));
  });

  const nowMs = Date.now();
  const c7 = nowMs - 8 * 86400_000;
  const c14 = nowMs - 15 * 86400_000;
  const c30 = nowMs - 31 * 86400_000;
  const c6m = nowMs - 186 * 86400_000;
  const c1y = nowMs - 367 * 86400_000;
  let total = 0, d7 = 0, d14 = 0, d30 = 0, m6 = 0, y1 = 0;
  for (const t of sorted) {
    if (t.is_reconciliation === true) continue;
    total++;
    const ts = getExitMs(t);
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

  const afterCursor = cursorTs > 0
    ? sorted.filter((t) => {
        const ts = getExitMs(t);
        return ts < cursorTs || (ts === cursorTs && String(t.id || '') < cursorId);
      })
    : sorted;
  const hasMore = afterCursor.length > limit;
  const page = hasMore ? afterCursor.slice(0, limit) : afterCursor;
  const last = page[page.length - 1];
  const nextCursor = hasMore && last?.id && getExitMs(last) > 0 ? `${getExitMs(last)}:${last.id}` : null;
  const trades = includeSnapshot
    ? page
    : page.map((t: any) => {
        if (!t || t.entry_signal_snapshot === undefined) return t;
        const { entry_signal_snapshot: _snap, ...rest } = t;
        return rest;
      });

  res.json({
    trades,
    totalCount: total,
    nextCursor,
    hasMore,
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
  return computeSessionAnalyticsHelper(trades, state.totalPnl, startingBal);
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

function buildServerKlines(rawSym: string, interval: string, limit: number, endTime: number, anchorPriceRaw: number) {
  return buildServerKlinesHelper(prices, rawSym, interval, limit, endTime, anchorPriceRaw);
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
    const pattern = detectMacdDivConvPattern(closedSlice, macdData as any, {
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

async function executeLightweightBacktest(
  body: any,
  options?: { onProgress?: (ev: any) => void; signal?: AbortSignal }
) {
  return executeLightweightBacktestHelper(body, { stateConfig: state.config, prices }, options);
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

  const heartbeatTimer = setInterval(() => {
    writeFrame({ type: 'ping', ts: Date.now() });
  }, 12_000);
  heartbeatTimer.unref?.();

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
    clearInterval(heartbeatTimer);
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
  if (
    normalizedName.startsWith('/') ||
    normalizedName.includes('//') ||
    normalizedName.includes('\\') ||
    normalizedName.includes('..') ||
    normalizedName.includes(';') ||
    normalizedName.includes('\0') ||
    /<[a-zA-Z!/]/.test(normalizedName) ||
    !/^[a-zA-Z0-9_\s.\-()><=%+,\[\]/]+$/.test(normalizedName)
  ) {
    return res.status(400).json({
      message: 'Preset name can only contain alphanumeric characters, spaces, underscores, dots, hyphens, slashes (/), and safe descriptive characters like (), ><=, %, +, ,, and []',
    });
  }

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

const safeDecodeURIComponent = (value: string) => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

app.patch('/presets/:name', (req, res) => {
  const name = safeDecodeURIComponent(String(req.params.name || '')).trim();
  if (
    !name ||
    name.length > 100 ||
    name.startsWith('/') ||
    name.includes('//') ||
    name.includes('\\') ||
    name.includes('..') ||
    name.includes(';') ||
    name.includes('\0') ||
    /<[a-zA-Z!/]/.test(name) ||
    !/^[a-zA-Z0-9_\s.\-()><=%+,\[\]/]+$/.test(name)
  ) {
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
  const name = safeDecodeURIComponent(String(req.params.name || '')).trim();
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

app.get('/api/bnf/scan', async (req, res) => {
  try {
    const q = req.query || {};
    const source = String(q.source || 'demo').toLowerCase();
    const scanQuery = {
      maPeriod: q.maPeriod ? Number(q.maPeriod) : undefined,
      baseThresholdPct: q.baseThresholdPct ? Number(q.baseThresholdPct) : undefined,
      marketRegime: typeof q.marketRegime === 'string' ? (q.marketRegime as BnfMarketRegime) : undefined,
      volatilityTier: typeof q.volatilityTier === 'string' ? (q.volatilityTier as BnfVolatilityTier | 'auto') : 'auto' as const,
      useRegimeAdjustments: q.useRegimeAdjustments !== 'false',
      minRvol: q.minRvol ? Number(q.minRvol) : undefined,
      minLowerWickPct: q.minLowerWickPct ? Number(q.minLowerWickPct) : undefined,
      slBufferPct: q.slBufferPct !== undefined ? Number(q.slBufferPct) : undefined,
      exitTargetDevPct: q.exitTargetDevPct !== undefined ? Number(q.exitTargetDevPct) : undefined,
      timeframe: typeof q.timeframe === 'string' ? q.timeframe : '1d',
      leaderSurgePct: q.leaderSurgePct ? Number(q.leaderSurgePct) : undefined,
    };

    if (source === 'live') {
      const result = await fetchLiveBnfCryptoScan({
        ...scanQuery,
        refresh: q.refresh === 'true' || q.refresh === '1',
      });
      return res.json(result);
    }

    const result = runBnfUniverseScan(prices, scanQuery);
    return res.json(result);
  } catch (err: any) {
    const status = Number(err?.statusCode) === 503 ? 503 : 500;
    return res.status(status).json({
      error: err?.message || 'Failed to execute BNF scan',
      code: err?.code || 'BNF_SCAN_ERROR',
    });
  }
});

app.post('/api/bnf/paper-order', (req, res) => {
  const { symbol, entryPrice, stopLossPrice, targetPrice, quantity, notional, maxRiskDollars, strategyLabel } = req.body || {};
  const sym = String(symbol || '').trim().toUpperCase();
  const entry = Number(entryPrice);
  const sl = Number(stopLossPrice);
  const tp = Number(targetPrice);
  const qty = Number(quantity);

  if (
    !/^[A-Z0-9]{2,20}$/.test(sym) ||
    !Number.isFinite(entry) || entry <= 0 ||
    !Number.isFinite(sl) || sl <= 0 ||
    sl >= entry ||
    !Number.isFinite(qty) || qty <= 0
  ) {
    return res.status(400).json({ error: 'Valid symbol, entryPrice > stopLossPrice > 0, and quantity > 0 are required.' });
  }

  const ts = Date.now();
  const riskDist = Math.abs(entry - sl);
  const trade = {
    id: `bnf-paper-${sym}-${ts}`,
    sessionId: state.strategyId || 'default-session',
    symbol: sym,
    side: 'LONG',
    direction: 'long',
    entry_price: entry,
    current_price: entry,
    mark_price: entry,
    last_price: entry,
    sl_price: sl,
    current_sl: sl,
    initial_sl: sl,
    initial_sl_price: sl,
    tp_price: Number.isFinite(tp) && tp > 0 ? tp : undefined,
    quantity: Number(qty.toFixed(qty >= 1 ? 4 : 6)),
    notional: Number((Number(notional) || entry * qty).toFixed(2)),
    risk_usdt: Number((Number(maxRiskDollars) || riskDist * qty).toFixed(2)),
    pnl: 0,
    pnl_pct: 0,
    rr: 0,
    max_rr: 0,
    max_rr_achieved: 0,
    min_rr: 0,
    min_rr_achieved: 0,
    status: 'OPEN',
    paper_mode: true,
    trading_mode: 'paper',
    strategy_label: String(strategyLabel || 'BNF Mean-Reversion (25-MA)'),
    timestamp: ts,
  };

  state.activeTrades.unshift(trade);
  saveSessionStateToDisk();
  addLog(`[BNF Paper Entry] Opened LONG ${sym} @ ${entry} · SL ${sl} · TP ${tp || 'MA'} · Qty ${trade.quantity}`, 'info');
  broadcast({ type: 'trade', event: 'opened', symbol: sym, trade });
  broadcast({ type: 'status', ...getStatusSnapshot() });
  return res.json({ success: true, trade });
});

// Guard API route prefixes so unmatched API endpoints return JSON 404 instead of SPA HTML
const API_ROUTE_PREFIXES = ['/session/', '/settings/', '/monitoring/', '/presets/', '/auth/', '/health', '/api/'];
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
        allowedHosts: true,
        proxy: {},
      },
      appType: 'spa',
      root: path.resolve(__dirname, 'frontend'),
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'frontend/dist');
    app.use(express.static(distPath));
    app.get('/{*splat}', (req, res) => {
      res.sendFile(path.resolve(distPath, 'index.html'));
    });
  }

  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;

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
process.on('unhandledRejection', (reason) => {
  console.error('[Unhandled Rejection]:', reason);
});

startServer().catch(err => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
