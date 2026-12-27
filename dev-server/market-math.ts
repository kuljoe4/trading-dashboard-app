import { evaluateHtfEmaCrossFromCandles } from '../frontend/src/utils/htfEmaCross.js';
import { buildMtfCorrelationMatrix, MTF_INTERVALS } from '../frontend/src/utils/mtfCorrelation.js';
import { BoundedIndicatorCache } from '../backend/node/src/engine/efficiency-noise.util';
import { computeAtrSwingStop } from '../backend/node/src/engine/regime-pullback.util';

export const ATOMIC_CONFIG_MAP_KEYS = new Set([
  'signal_params',
  'exit_signal_delays',
  'exit_signal_actions',
  'signal_timeframes',
  'scanner_weights',
]);

export function deepMergeConfig(target: any, source: any): any {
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

export interface PriceInfo {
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

export const SYMBOLS = [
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

export const SERVER_KLINE_INTERVAL_MS: Record<string, number> = {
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

export const serverErHysteresisCache = new BoundedIndicatorCache<boolean>(500);
const serverRegimeCache = new BoundedIndicatorCache<any>(1500);
const serverHtfCrossCache = new Map<string, { key: string; summary: any }>();
const serverMtfMatrixCache = new Map<string, { ts: number; payload: any }>();

export function getServerCachedRegime<T>(key: string, computeFn: () => T): T {
  const hit = serverRegimeCache.get(key);
  if (hit !== undefined) return hit as T;
  const val = computeFn();
  serverRegimeCache.set(key, val);
  return val;
}

export function createInitialPricesMap(now: number): Map<string, PriceInfo> {
  const prices = new Map<string, PriceInfo>();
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

  return prices;
}

export function resolveCfgSignalParam(cfg: any, sigType: string, baseType: string, key: string, fallback: any) {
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

export function parseIntervalMs(interval: string): number {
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

export function sampleTradeCandles(candles: any[], start: number, end: number, maxBars = 60) {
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

export function buildServerKlines(
  prices: Map<string, PriceInfo>,
  rawSym: string,
  interval: string,
  limit: number,
  endTime: number,
  anchorPriceRaw: number,
) {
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

export function getCachedServerHtfCross(prices: Map<string, PriceInfo>, symbol: string, cfg?: any) {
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

export function getCachedServerMtfMatrix(
  prices: Map<string, PriceInfo>,
  candidateSymbols: string[],
  lookback = 36,
  maxPairwise = 12,
) {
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

export function computeSlForCandidate(
  entryPrice: number,
  isLong: boolean,
  cfg: any,
  ohlc: any[],
  decimals = 4,
  patternLow?: number,
  patternHigh?: number,
) {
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
  } else if (slType === 'bnf_wick' && Array.isArray(ohlc) && ohlc.length > 0) {
    const sigBar = ohlc.length >= 2 ? ohlc[ohlc.length - 2] : ohlc[ohlc.length - 1];
    const bufPct = Math.max(0, Number(cfg?.signal_params?.bnf_sl_buffer_pct ?? cfg?.bnf_sl_buffer_pct ?? 0.5));
    const wickTip = isLong ? sigBar.low * (1 - bufPct / 100) : sigBar.high * (1 + bufPct / 100);
    rawDistPct = entryPrice > 0 ? (Math.abs(entryPrice - wickTip) / entryPrice) * 100 : slDistCfg;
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
