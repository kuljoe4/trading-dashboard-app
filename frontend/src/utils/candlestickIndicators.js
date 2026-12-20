/**
 * Pure, zero-dependency, single-pass O(N) indicator & marker engine for the
 * on-demand Trade & Snapshot Candlestick Chart.
 *
 * Extracts ONLY the indicators actually configured/used by the trade's strategy
 * so the chart stays crisp, accurate, and completely clutter-free.
 */

export const SUPPORTED_CHART_INTERVALS = ['1m', '3m', '5m', '15m', '30m', '1h', '4h', '1d'];

export const INTERVAL_MS = {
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

const REGIME_FILTER_SIGNAL_BASES = new Set([
  'adx',
  'efficiency_ratio',
  'er_filter',
  'choppiness',
  'ema_slope',
  'relative_volume',
  'atr_percentile',
  'vwap_filter',
  'vwap',
  'noise_band',
  'htf_ema',
  'htf_trend',
]);

function normalizeValidChartInterval(raw) {
  const tok = String(raw || '').trim().toLowerCase();
  if (!tok || tok === 'default') return null;
  return INTERVAL_MS[tok] ? tok : null;
}

function getSignalBaseToken(rawSig) {
  const tok = String(rawSig || '').trim().toLowerCase();
  if (!tok) return '';
  return tok.replace(/__\w+$/, '').replace(/_\d+$/, '');
}

function resolveSignalExecutionTf(sig, base, cfg, tradeDetails, fallbackScanTf) {
  // 1. Exact timeframe recorded on the trade's entry signal snapshot
  const snapTf = normalizeValidChartInterval(
    tradeDetails?.[sig]?.timeframe ?? tradeDetails?.[base]?.timeframe
  );
  if (snapTf) return { tf: snapTf, explicit: true };

  // 2. Per-signal timeframe override configured on the strategy
  const mapTf = normalizeValidChartInterval(
    cfg.signal_timeframes?.[sig] ?? cfg.signal_timeframes?.[base]
  );
  if (mapTf) return { tf: mapTf, explicit: true };

  // 3. HTF Breakout uses htf_breakout_trigger_timeframe (not ref TF and not scan_interval)
  if (base === 'htf_breakout' || base === 'prev_day_breakout') {
    const sp = cfg.signal_params && typeof cfg.signal_params === 'object' ? cfg.signal_params : {};
    let trigRaw = sp.htf_breakout_trigger_timeframe ?? cfg.htf_breakout_trigger_timeframe;
    if (sig !== base) {
      const suffix = sig.slice(base.length);
      if (sp[`htf_breakout_trigger_timeframe${suffix}`]) {
        trigRaw = sp[`htf_breakout_trigger_timeframe${suffix}`];
      }
    }
    const trigTf = normalizeValidChartInterval(trigRaw);
    if (trigTf) return { tf: trigTf, explicit: true };
  }

  // 4. Signal uses 'default' -> inherits base/scan timeframe
  return fallbackScanTf ? { tf: fallbackScanTf, explicit: false } : null;
}

/**
 * Resolves the strategy's main execution timeframe for candlestick charts,
 * prioritizing actual entry/execution signal timeframes over `scan_interval`
 * and higher-timeframe regime filters (e.g., 1h scan/filters + 5m execution -> 5m;
 * 5m scan + 1h entry signals -> 1h).
 */
export function resolveStrategyExecutionInterval(strategyConfig = {}, trade = null) {
  const baseCfg = strategyConfig && typeof strategyConfig === 'object' ? strategyConfig : {};
  const snapCfg =
    trade?.entry_signal_snapshot?.config && typeof trade.entry_signal_snapshot.config === 'object'
      ? trade.entry_signal_snapshot.config
      : null;
  const tradeCfg =
    trade?.strategy_config && typeof trade.strategy_config === 'object'
      ? trade.strategy_config
      : null;

  const cfg = {
    ...baseCfg,
    ...(snapCfg || {}),
    ...(tradeCfg || {}),
    signal_params: {
      ...(baseCfg.signal_params || {}),
      ...(snapCfg?.signal_params || {}),
      ...(tradeCfg?.signal_params || {}),
    },
    signal_timeframes: {
      ...(baseCfg.signal_timeframes || {}),
      ...(snapCfg?.signal_timeframes || {}),
      ...(tradeCfg?.signal_timeframes || {}),
    },
  };

  // Explicit execution timeframe override if set directly on config
  const explicitExecTf = normalizeValidChartInterval(
    cfg.execution_interval ?? cfg.execution_timeframe ?? cfg.timeframe
  );
  if (explicitExecTf) return explicitExecTf;

  const fallbackScanTf = normalizeValidChartInterval(
    cfg.scan_interval ?? cfg.signal_timeframe ?? cfg.kline_interval
  );

  const tradeDetails = {
    ...(trade?.signal_details && typeof trade.signal_details === 'object' ? trade.signal_details : {}),
    ...(trade?.entry_signal_snapshot?.signalResult?.details &&
    typeof trade.entry_signal_snapshot.signalResult.details === 'object'
      ? trade.entry_signal_snapshot.signalResult.details
      : {}),
  };

  const entrySignals = [];
  const pushUnique = (arr) => {
    if (!Array.isArray(arr)) return;
    for (let i = 0; i < arr.length; i++) {
      const tok = String(arr[i] || '').trim().toLowerCase();
      if (tok && !entrySignals.includes(tok)) entrySignals.push(tok);
    }
  };
  pushUnique(cfg.enabled_signals);
  pushUnique(cfg.entry_signals);
  pushUnique(cfg.active_signals);
  pushUnique(cfg.required_signals);
  if (entrySignals.length === 0) {
    pushUnique(trade?.entry_signal_snapshot?.signalResult?.firedSignals);
    pushUnique(Object.keys(tradeDetails));
  }

  const pickFastest = (list) => {
    let best = null;
    let bestMs = Infinity;
    for (let i = 0; i < list.length; i++) {
      const tf = list[i];
      const ms = INTERVAL_MS[tf];
      if (ms && ms < bestMs) {
        bestMs = ms;
        best = tf;
      }
    }
    return best;
  };

  const execTfs = [];
  const filterTfs = [];

  for (let i = 0; i < entrySignals.length; i++) {
    const sig = entrySignals[i];
    const base = getSignalBaseToken(sig);
    if (!base || base === 'trigger_candle_exit') continue;
    const resolved = resolveSignalExecutionTf(sig, base, cfg, tradeDetails, fallbackScanTf);
    if (!resolved) continue;
    if (REGIME_FILTER_SIGNAL_BASES.has(base)) {
      filterTfs.push(resolved.tf);
    } else {
      execTfs.push(resolved.tf);
    }
  }

  // Primary: fastest execution/entry signal timeframe (ignores HTF regime filters & scan_interval)
  const fastestExec = pickFastest(execTfs);
  if (fastestExec) return fastestExec;

  // Secondary: if strategy only has filter/band signals (e.g. noise_band + efficiency_ratio)
  const fastestFilter = pickFastest(filterTfs);
  if (fastestFilter) return fastestFilter;

  // Tertiary: inspect raw signal_timeframes keys when enabled_signals wasn't provided
  if (cfg.signal_timeframes && typeof cfg.signal_timeframes === 'object') {
    const rawExec = [];
    const rawFilter = [];
    for (const [k, v] of Object.entries(cfg.signal_timeframes)) {
      const valid = normalizeValidChartInterval(v);
      if (!valid) continue;
      const base = getSignalBaseToken(k);
      if (REGIME_FILTER_SIGNAL_BASES.has(base)) rawFilter.push(valid);
      else rawExec.push(valid);
    }
    const bestRaw = pickFastest(rawExec) || pickFastest(rawFilter);
    if (bestRaw) return bestRaw;
  }

  // Final fallback: scan/base interval or trigger candle timeframe
  if (fallbackScanTf) return fallbackScanTf;
  const triggerCandleTf = normalizeValidChartInterval(trade?.trigger_candle_timeframe);
  if (triggerCandleTf) return triggerCandleTf;
  return '15m';
}

/**
 * Resolves the best native chart timeframe for a strategy config or trade snapshot.
 * Delegates to the strategy's main execution timeframe rather than raw scan_interval.
 */
export function resolveChartIntervalForStrategy(strategyConfig = {}, trade = null) {
  return resolveStrategyExecutionInterval(strategyConfig, trade);
}

/**
 * Computes Exponential Moving Average in O(N) single pass.
 */
export function computeEMA(closes, period = 14) {
  const len = closes.length;
  const p = Math.max(2, Math.floor(Number(period) || 14));
  const out = new Array(len).fill(null);
  if (len === 0) return out;
  const k = 2 / (p + 1);
  let sum = 0;
  let ema = null;
  for (let i = 0; i < len; i++) {
    const v = Number(closes[i]);
    if (!Number.isFinite(v)) continue;
    if (ema === null) {
      sum += v;
      if (i + 1 === p) {
        ema = sum / p;
        out[i] = ema;
      } else if (len < p && i === len - 1) {
        out[i] = sum / (i + 1);
      }
    } else {
      ema = v * k + ema * (1 - k);
      out[i] = ema;
    }
  }
  return out;
}

/**
 * Computes Simple Moving Average in O(N) sliding window.
 */
export function computeSMA(closes, period = 20) {
  const len = closes.length;
  const p = Math.max(2, Math.floor(Number(period) || 20));
  const out = new Array(len).fill(null);
  let sum = 0;
  for (let i = 0; i < len; i++) {
    sum += Number(closes[i]) || 0;
    if (i >= p) sum -= Number(closes[i - p]) || 0;
    if (i >= p - 1) out[i] = sum / p;
  }
  return out;
}

/**
 * Computes Bollinger Bands (upper, middle, lower) in O(N).
 */
export function computeBollinger(closes, period = 20, stdMult = 2) {
  const len = closes.length;
  const p = Math.max(2, Math.floor(Number(period) || 20));
  const mult = Number.isFinite(Number(stdMult)) && Number(stdMult) > 0 ? Number(stdMult) : 2;
  const upper = new Array(len).fill(null);
  const middle = new Array(len).fill(null);
  const lower = new Array(len).fill(null);
  let sum = 0;
  let sumSq = 0;
  for (let i = 0; i < len; i++) {
    const v = Number(closes[i]) || 0;
    sum += v;
    sumSq += v * v;
    if (i >= p) {
      const old = Number(closes[i - p]) || 0;
      sum -= old;
      sumSq -= old * old;
    }
    if (i >= p - 1) {
      const mean = sum / p;
      const variance = Math.max(0, sumSq / p - mean * mean);
      const sd = Math.sqrt(variance);
      middle[i] = mean;
      upper[i] = mean + mult * sd;
      lower[i] = mean - mult * sd;
    }
  }
  return { upper, middle, lower };
}

/**
 * Computes session VWAP in O(N).
 */
export function computeVWAP(candles) {
  const len = candles.length;
  const out = new Array(len).fill(null);
  let cumPV = 0;
  let cumV = 0;
  for (let i = 0; i < len; i++) {
    const c = candles[i];
    const tp = (c.high + c.low + c.close) / 3;
    const vol = Math.max(Number(c.volume) || 0, 1);
    cumPV += tp * vol;
    cumV += vol;
    out[i] = cumPV / cumV;
  }
  return out;
}

/**
 * Computes Donchian / Lookback High-Low Breakout Channel in O(N * P) (tiny P <= 50).
 */
export function computeDonchian(candles, period = 20) {
  const len = candles.length;
  const p = Math.max(2, Math.min(60, Math.floor(Number(period) || 20)));
  const upper = new Array(len).fill(null);
  const lower = new Array(len).fill(null);
  for (let i = p - 1; i < len; i++) {
    let hi = -Infinity;
    let lo = Infinity;
    for (let j = i - p + 1; j <= i; j++) {
      if (candles[j].high > hi) hi = candles[j].high;
      if (candles[j].low < lo) lo = candles[j].low;
    }
    upper[i] = hi;
    lower[i] = lo;
  }
  return { upper, lower };
}

/**
 * Computes Wilder's ATR & Supertrend in O(N).
 */
export function computeSupertrend(candles, period = 10, mult = 3) {
  const len = candles.length;
  const p = Math.max(2, Math.floor(Number(period) || 10));
  const m = Number.isFinite(Number(mult)) && Number(mult) > 0 ? Number(mult) : 3;
  const values = new Array(len).fill(null);
  const dirs = new Array(len).fill(0); // +1 bullish, -1 bearish
  if (len < p + 1) return { values, dirs };

  let atr = 0;
  let upperBand = 0;
  let lowerBand = 0;
  let dir = 1;

  for (let i = 0; i < len; i++) {
    const c = candles[i];
    const prevClose = i > 0 ? candles[i - 1].close : c.open;
    const tr = Math.max(
      c.high - c.low,
      Math.abs(c.high - prevClose),
      Math.abs(c.low - prevClose)
    );
    if (i < p) {
      atr += tr / p;
      continue;
    }
    atr = (atr * (p - 1) + tr) / p;
    const hl2 = (c.high + c.low) / 2;
    const basicUpper = hl2 + m * atr;
    const basicLower = hl2 - m * atr;

    if (i === p) {
      upperBand = basicUpper;
      lowerBand = basicLower;
      dir = c.close >= hl2 ? 1 : -1;
    } else {
      upperBand = basicUpper < upperBand || prevClose > upperBand ? basicUpper : upperBand;
      lowerBand = basicLower > lowerBand || prevClose < lowerBand ? basicLower : lowerBand;
      if (dir === -1 && c.close > upperBand) dir = 1;
      else if (dir === 1 && c.close < lowerBand) dir = -1;
    }
    values[i] = dir === 1 ? lowerBand : upperBand;
    dirs[i] = dir;
  }

  return { values, dirs };
}

/**
 * Computes Wilder's RSI in O(N).
 */
export function computeRSI(closes, period = 14) {
  const len = closes.length;
  const p = Math.max(2, Math.floor(Number(period) || 14));
  const out = new Array(len).fill(null);
  if (len <= p) return out;
  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= p; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gainSum += diff;
    else lossSum += -diff;
  }
  let avgGain = gainSum / p;
  let avgLoss = lossSum / p;
  out[p] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = p + 1; i < len; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (p - 1) + gain) / p;
    avgLoss = (avgLoss * (p - 1) + loss) / p;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

/**
 * Computes MACD (line, signal, histogram) in O(N).
 */
export function computeMACD(closes, fast = 12, slow = 26, signalPeriod = 9) {
  const len = closes.length;
  const emaFast = computeEMA(closes, fast);
  const emaSlow = computeEMA(closes, slow);
  const macdLine = new Array(len).fill(null);
  const validVals = [];
  const validIdx = [];
  for (let i = 0; i < len; i++) {
    if (emaFast[i] !== null && emaSlow[i] !== null) {
      const v = emaFast[i] - emaSlow[i];
      macdLine[i] = v;
      validVals.push(v);
      validIdx.push(i);
    }
  }
  const sigCompact = computeEMA(validVals, signalPeriod);
  const signalLine = new Array(len).fill(null);
  const histogram = new Array(len).fill(null);
  for (let j = 0; j < validIdx.length; j++) {
    const idx = validIdx[j];
    const s = sigCompact[j];
    if (s !== null) {
      signalLine[idx] = s;
      histogram[idx] = macdLine[idx] - s;
    }
  }
  return { macdLine, signalLine, histogram };
}

/**
 * Computes per-bar MACD PBC (Pullback-to-Continuation) states for histogram color-coding.
 * Mirrors backend `macdPbcSignal` in `signal-engine.macd.ts`:
 *  - Trend filter: close > EMA(trendEma) for LONG, close < EMA(trendEma) for SHORT
 *  - Pullback: histogram slope contracts against trend (h < prevH for LONG, h > prevH for SHORT)
 *  - Entry window: slope reverses back into trend within `lookback` bars of a pullback,
 *    for bars 1..`maxContinuation` -> phase 'entry'
 *  - Late continuation: continuation count > `maxContinuation` -> phase 'late'
 *  - Off-trend / no prior pullback: phase 'off_trend' / 'neutral' (renders with momentum shades)
 */
export function computeMacdPbcStates(
  candles = [],
  histogram = [],
  { trendEma = 50, lookback = 10, maxContinuation = 2, entrySide = 'BOTH' } = {}
) {
  const len = Array.isArray(candles) ? candles.length : 0;
  const states = new Array(len).fill(null);
  if (len === 0 || !Array.isArray(histogram) || histogram.length !== len) return states;

  const emaPeriod = Math.max(2, Math.min(500, Math.floor(Number(trendEma) || 50)));
  const lb = Math.max(1, Math.min(100, Math.floor(Number(lookback) || 10)));
  const maxCont = Math.max(1, Math.min(50, Math.floor(Number(maxContinuation) || 2)));
  const rawSide = String(entrySide || 'BOTH').trim().toUpperCase();
  const normSide = rawSide === 'LONG' || rawSide === 'SHORT' ? rawSide : 'BOTH';

  const closes = new Array(len);
  for (let i = 0; i < len; i++) closes[i] = Number(candles[i]?.close);
  const emaSeries = computeEMA(closes, emaPeriod);

  for (let i = 0; i < len; i++) {
    const h = histogram[i];
    if (h === null || h === undefined || !Number.isFinite(h)) continue;
    const prevH = i > 0 ? histogram[i - 1] : null;
    const emaVal = emaSeries[i];
    const close = closes[i];
    if (
      prevH === null ||
      prevH === undefined ||
      !Number.isFinite(prevH) ||
      emaVal === null ||
      emaVal === undefined ||
      !Number.isFinite(close)
    ) {
      states[i] = { phase: 'warmup', side: null, continuationCount: 0, trendAligned: false };
      continue;
    }

    const isBullishTrend = close > emaVal;
    const side = isBullishTrend
      ? (normSide !== 'SHORT' ? 'LONG' : null)
      : (normSide !== 'LONG' ? 'SHORT' : null);

    if (!side) {
      states[i] = { phase: 'off_trend', side: null, continuationCount: 0, trendAligned: false };
      continue;
    }

    const slopeExpanding = side === 'LONG' ? h > prevH : h < prevH;
    const slopePullback = side === 'LONG' ? h < prevH : h > prevH;

    if (slopePullback) {
      states[i] = { phase: 'pullback', side, continuationCount: 0, trendAligned: true };
      continue;
    }

    if (slopeExpanding) {
      let hadPullback = false;
      const startScan = i - 1;
      const endScan = Math.max(1, i - lb);
      for (let j = startScan; j >= endScan; j--) {
        const hj = histogram[j];
        const hjPrev = histogram[j - 1];
        if (hj === null || hj === undefined || hjPrev === null || hjPrev === undefined) break;
        if (side === 'LONG' ? hj < hjPrev : hj > hjPrev) {
          hadPullback = true;
          break;
        }
      }

      if (hadPullback) {
        let continuationCount = 0;
        let idx = i;
        while (
          idx >= 1 &&
          histogram[idx] !== null &&
          histogram[idx] !== undefined &&
          histogram[idx - 1] !== null &&
          histogram[idx - 1] !== undefined &&
          (side === 'LONG'
            ? histogram[idx] > histogram[idx - 1]
            : histogram[idx] < histogram[idx - 1])
        ) {
          continuationCount++;
          idx--;
        }

        states[i] = {
          phase: continuationCount <= maxCont ? 'entry' : 'late',
          side,
          continuationCount,
          trendAligned: true,
        };
        continue;
      }
    }

    states[i] = { phase: 'neutral', side, continuationCount: 0, trendAligned: true };
  }

  return states;
}

/**
 * Resolves MACD histogram bar styling:
 *  - Momentum bars always use 4-shade green/red shading (strong when expanding, pale when fading).
 *  - When MACD PBC state is supplied, PBC phases are explicitly color-coded on the histogram:
 *      - 'entry' LONG  -> Electric Cyan (#22d3ee) + bright cyan tip cap
 *      - 'entry' SHORT -> Vivid Orange (#fb923c) + bright orange tip cap
 *      - 'pullback'    -> Cool Blue (#60a5fa) (coiling/arming in trend)
 *      - 'late'        -> Muted Purple (#a855f7) (past maxContinuation entry window)
 *      - other phases  -> 4-shade green/red momentum shading
 */
export function getMacdHistogramBarStyle(h, prevH = null, pbcState = null) {
  const isPos = Number(h) >= 0;
  const hasPrev = prevH !== null && prevH !== undefined && Number.isFinite(Number(prevH));
  const isExpanding = !hasPrev
    ? true
    : isPos
      ? Number(h) > Number(prevH)
      : Number(h) < Number(prevH);

  if (pbcState && pbcState.phase === 'entry') {
    if (pbcState.side === 'SHORT') {
      return {
        fill: 'rgba(251, 146, 60, 0.92)',
        cap: '#fed7aa',
        tag: `PBC SHORT #${pbcState.continuationCount || 1}`,
        phase: 'entry',
        side: 'SHORT',
        isExpanding,
      };
    }
    return {
      fill: 'rgba(34, 211, 238, 0.92)',
      cap: '#a5f3fc',
      tag: `PBC LONG #${pbcState.continuationCount || 1}`,
      phase: 'entry',
      side: 'LONG',
      isExpanding,
    };
  }

  if (pbcState && pbcState.phase === 'pullback') {
    return {
      fill: 'rgba(96, 165, 250, 0.56)',
      cap: null,
      tag: pbcState.side ? `PBC PB (${pbcState.side === 'SHORT' ? 'S' : 'L'})` : 'PBC PB',
      phase: 'pullback',
      side: pbcState.side || null,
      isExpanding,
    };
  }

  if (pbcState && pbcState.phase === 'late') {
    return {
      fill: 'rgba(168, 85, 247, 0.48)',
      cap: null,
      tag: `PBC LATE #${pbcState.continuationCount || ''}`.trim(),
      phase: 'late',
      side: pbcState.side || null,
      isExpanding,
    };
  }

  // Standard 4-shade momentum coloring (strong vs fading green/red)
  const fill = isPos
    ? isExpanding
      ? 'rgba(14, 203, 129, 0.78)'
      : 'rgba(14, 203, 129, 0.26)'
    : isExpanding
      ? 'rgba(246, 70, 93, 0.78)'
      : 'rgba(246, 70, 93, 0.26)';

  return {
    fill,
    cap: null,
    tag: null,
    phase: pbcState?.phase || 'momentum',
    side: isPos ? 'LONG' : 'SHORT',
    isExpanding,
  };
}

/**
 * Computes MACD Impulse 2nd-candle engulfing target zones for Candlestick Chart visualization.
 * Mirrors backend `macdImpulseSignal` (direction-agnostic candle #1, 3 engulfing modes):
 *   - 'body': c2 body engulfs c1 body in trade direction
 *   - 'range': c2 full H/L range engulfs c1 full H/L range in trade direction
 *   - 'close_range': c2 closes beyond c1 high (LONG) or c1 low (SHORT)
 */
export function computeMacdSecondEngulfZones(
  candles = [],
  { fast = 12, slow = 26, signal = 9, mode = 'body', allowFirstOpposite = false, allowFirstAny = false } = {}
) {
  const len = Array.isArray(candles) ? candles.length : 0;
  if (len < 10) return { zones: [], activeZone: null };
  const normMode = String(mode || 'off').trim().toLowerCase();
  if (normMode !== 'body' && normMode !== 'range' && normMode !== 'close_range') {
    return { zones: [], activeZone: null };
  }

  const closes = new Array(len);
  for (let i = 0; i < len; i++) closes[i] = Number(candles[i].close);
  const { histogram } = computeMACD(closes, fast, slow, signal);

  const checkEngulf = (prevC, currC, side) => {
    const pO = Number(prevC.open);
    const pC = Number(prevC.close);
    const pH = Number(prevC.high);
    const pL = Number(prevC.low);
    const cO = Number(currC.open);
    const cC = Number(currC.close);
    const cH = Number(currC.high);
    const cL = Number(currC.low);
    const pBodyLow = Math.min(pO, pC);
    const pBodyHigh = Math.max(pO, pC);
    const cBodyLow = Math.min(cO, cC);
    const cBodyHigh = Math.max(cO, cC);
    if (side === 'LONG') {
      if (normMode === 'body') return cC > cO && cBodyLow <= pBodyLow && cBodyHigh > pBodyHigh;
      if (normMode === 'range') return cC > cO && cL < pL && cH > pH;
      if (normMode === 'close_range') return cC > pH;
    } else {
      if (normMode === 'body') return cC < cO && cBodyHigh >= pBodyHigh && cBodyLow < pBodyLow;
      if (normMode === 'range') return cC < cO && cH > pH && cL < pL;
      if (normMode === 'close_range') return cC < pL;
    }
    return false;
  };

  const zones = [];
  let activeZone = null;

  for (let i = 1; i < len; i++) {
    const hPrev = histogram[i - 1];
    const hCurr = histogram[i];
    if (hPrev === null || hCurr === null) continue;

    const flipLong = hPrev <= 0 && hCurr > 0;
    const flipShort = hPrev >= 0 && hCurr < 0;
    if (!flipLong && !flipShort) continue;

    const side = flipLong ? 'LONG' : 'SHORT';
    const c1 = candles[i];
    const c1Open = Number(c1.open);
    const c1Close = Number(c1.close);
    const c1High = Number(c1.high);
    const c1Low = Number(c1.low);
    if (!Number.isFinite(c1Open) || !Number.isFinite(c1Close) || !Number.isFinite(c1High) || !Number.isFinite(c1Low)) {
      continue;
    }

    // Optional fast-track: Candle #1 engulfs preceding Candle #0 (either any direction or opposite-only)
    if ((allowFirstAny || allowFirstOpposite) && i >= 1) {
      const c0 = candles[i - 1];
      const c0Open = Number(c0.open);
      const c0Close = Number(c0.close);
      const c0High = Number(c0.high);
      const c0Low = Number(c0.low);
      const isOpp = side === 'LONG' ? c0Close < c0Open : c0Close > c0Open;
      if (
        (allowFirstAny || isOpp) &&
        Number.isFinite(c0Open) &&
        Number.isFinite(c0Close) &&
        Number.isFinite(c0High) &&
        Number.isFinite(c0Low) &&
        checkEngulf(c0, c1, side)
      ) {
        const c0Upper = normMode === 'body' ? Math.max(c0Open, c0Close) : c0High;
        const c0Lower = normMode === 'body' ? Math.min(c0Open, c0Close) : c0Low;
        const z = {
          c1Idx: i - 1,
          c2Idx: i,
          side,
          mode: normMode,
          upper: c0Upper,
          lower: c0Lower,
          targetPrice: side === 'LONG' ? c0Upper : c0Lower,
          state: 'engulfed_bar1',
        };
        zones.push(z);
        if (i === len - 1) activeZone = z;
        continue;
      }
    }

    const c1BodyLow = Math.min(c1Open, c1Close);
    const c1BodyHigh = Math.max(c1Open, c1Close);
    const upper = normMode === 'body' ? c1BodyHigh : c1High;
    const lower = normMode === 'body' ? c1BodyLow : c1Low;
    const targetPrice = side === 'LONG' ? upper : lower;

    // Case 1: Live bar #1 (latest candle just flipped MACD histogram)
    if (i === len - 1) {
      const z = {
        c1Idx: i,
        c2Idx: null,
        side,
        mode: normMode,
        upper,
        lower,
        targetPrice,
        state: 'armed_bar1',
      };
      zones.push(z);
      activeZone = z;
      continue;
    }

    // Case 2: Check candle #2 if histogram remains on the same side
    const c2Idx = i + 1;
    const h2 = histogram[c2Idx];
    const sameSideBar2 = h2 !== null && (side === 'LONG' ? h2 > 0 : h2 < 0);
    if (!sameSideBar2) continue;

    const c2 = candles[c2Idx];
    const passed = checkEngulf(c1, c2, side);

    const isLatestBar2 = c2Idx === len - 1;
    const state = passed ? 'engulfed' : isLatestBar2 ? 'awaiting_bar2' : 'missed';
    if (state !== 'missed') {
      const z = {
        c1Idx: i,
        c2Idx,
        side,
        mode: normMode,
        upper,
        lower,
        targetPrice,
        state,
      };
      zones.push(z);
      if (isLatestBar2) activeZone = z;
    }
  }

  return { zones, activeZone };
}

/**
 * Computes Kaufman Efficiency Ratio (ER) time-series in O(N) single pass.
 * Matches backend `efficiency-noise.util.ts`:
 *   ER[i] = |Close[i] - Close[i - N]| / sum_{k = i - N + 1..i} |Close[k] - Close[k - 1]|
 */
export function computeEfficiencyRatioSeries(closes, period = 10) {
  const len = Array.isArray(closes) ? closes.length : 0;
  const p = Math.max(2, Math.min(100, Math.floor(Number(period) || 10)));
  const series = new Array(len).fill(null);
  const dirs = new Array(len).fill(0); // +1 up, -1 down, 0 neutral
  if (len <= p) return { series, dirs };

  const stepDiffs = new Float64Array(len);
  let pathSum = 0;

  for (let i = 1; i < len; i++) {
    const cur = Number(closes[i]);
    const prev = Number(closes[i - 1]);
    const diff = Number.isFinite(cur) && Number.isFinite(prev) ? Math.abs(cur - prev) : 0;
    stepDiffs[i] = diff;
    pathSum += diff;
    if (i > p) {
      pathSum -= stepDiffs[i - p];
      if (pathSum < 0) pathSum = 0;
    }
    if (i >= p) {
      const startClose = Number(closes[i - p]);
      if (Number.isFinite(cur) && Number.isFinite(startClose) && cur > 0 && startClose > 0) {
        const net = cur - startClose;
        const absNet = Math.abs(net);
        const er = pathSum > 1e-12 ? Math.min(1, Math.max(0, absNet / pathSum)) : 0;
        series[i] = er;
        dirs[i] = net > 1e-12 ? 1 : net < -1e-12 ? -1 : 0;
      }
    }
  }

  return { series, dirs };
}

const MS_PER_UTC_DAY = 86_400_000;

/**
 * Computes Volatility Noise Band (upper, anchor, lower) time-series in O(N) single pass.
 * Matches backend `efficiency-noise.util.ts` bar-for-bar:
 * - Anchor: 'day_open' (UTC 00:00 open), 'rolling_open' (open N bars ago), or 'prev_close'
 * - Volatility: 'avg_abs_move' (70% body + 30% range) or 'atr' over prior `lookback` completed bars
 * - Tracks `dayBreak[i]` when UTC day rolls over so canvas cleanly breaks day_open lines.
 */
export function computeNoiseBandSeries(
  candles,
  { anchor = 'day_open', lookback = 14, multiplier = 1.0, volMethod = 'avg_abs_move' } = {}
) {
  const len = Array.isArray(candles) ? candles.length : 0;
  const lb = Math.max(3, Math.min(100, Math.floor(Number(lookback) || 14)));
  const mult = Math.max(0.2, Math.min(5.0, Number(multiplier) || 1.0));
  const anchorType =
    anchor === 'rolling_open' || anchor === 'prev_close' ? anchor : 'day_open';
  const method = volMethod === 'atr' ? 'atr' : 'avg_abs_move';

  const upper = new Array(len).fill(null);
  const anchorSeries = new Array(len).fill(null);
  const lower = new Array(len).fill(null);
  const dayBreak = new Array(len).fill(false);

  if (len <= lb) {
    return { upper, anchor: anchorSeries, lower, dayBreak };
  }

  const barMetrics = new Float64Array(len);
  let metricSum = 0;
  let currentUtcDay = -1;
  let dayOpenPrice = 0;

  for (let i = 0; i < len; i++) {
    const c = candles[i];
    const o = Number(c?.open);
    const h = Number(c?.high);
    const l = Number(c?.low);
    const cl = Number(c?.close);
    const rawTs = Number(c?.openTime ?? c?.time ?? c?.timestamp ?? 0);
    const tsMs = rawTs > 0 ? (rawTs < 1e11 ? rawTs * 1000 : rawTs) : 0;

    // Update UTC day open tracker in O(1)
    let isNewDay = false;
    if (tsMs > 0) {
      const dayIdx = Math.floor(tsMs / MS_PER_UTC_DAY);
      if (dayIdx !== currentUtcDay) {
        if (currentUtcDay !== -1) isNewDay = true;
        currentUtcDay = dayIdx;
        dayOpenPrice = Number.isFinite(o) && o > 0 ? o : cl;
      }
    }

    // Compute bands for bar i using strictly completed prior `lb` bars [i - lb .. i - 1]
    if (i >= lb) {
      let anchorPrice = 0;
      if (anchorType === 'prev_close') {
        anchorPrice = Number(candles[i - 1]?.close);
      } else if (anchorType === 'rolling_open') {
        anchorPrice = Number(candles[Math.max(0, i - lb)]?.open);
      } else if (dayOpenPrice > 0) {
        anchorPrice = dayOpenPrice;
        if (isNewDay) dayBreak[i] = true;
      } else {
        anchorPrice = Number(candles[Math.max(0, i - lb)]?.open);
      }

      if (!Number.isFinite(anchorPrice) || anchorPrice <= 0) {
        anchorPrice = Number(candles[i - 1]?.close) || cl;
      }

      if (Number.isFinite(anchorPrice) && anchorPrice > 0) {
        const avgMetric = metricSum / lb;
        const volRatio = method === 'atr' ? avgMetric / anchorPrice : avgMetric;
        const safeVolRatio = Math.max(Number.isFinite(volRatio) ? volRatio : 0, 0.0005);
        const halfWidth = anchorPrice * safeVolRatio * mult;
        anchorSeries[i] = anchorPrice;
        upper[i] = anchorPrice + halfWidth;
        lower[i] = Math.max(anchorPrice * 0.01, anchorPrice - halfWidth);
      }
    }

    // Push bar i's volatility contribution into sliding window for subsequent bars
    let mVal = 0;
    if (method === 'atr') {
      const prevClose = i > 0 ? Number(candles[i - 1]?.close) : o;
      if (Number.isFinite(h) && Number.isFinite(l) && Number.isFinite(prevClose)) {
        mVal = Math.max(h - l, Math.abs(h - prevClose), Math.abs(l - prevClose));
      }
    } else if (Number.isFinite(o) && o > 0 && Number.isFinite(cl)) {
      const bodyMove = Math.abs(cl - o) / o;
      const rangeMove = Number.isFinite(h) && Number.isFinite(l) && h >= l ? (h - l) / o : bodyMove;
      mVal = bodyMove * 0.7 + rangeMove * 0.3;
    }

    barMetrics[i] = mVal;
    metricSum += mVal;
    if (i >= lb) {
      metricSum -= barMetrics[i - lb];
      if (metricSum < 0) metricSum = 0;
    }
  }

  return { upper, anchor: anchorSeries, lower, dayBreak };
}

const OVERLAY_PALETTE = [
  '#f0b90b', // Binance Gold
  '#38bdf8', // Sky Cyan
  '#a855f7', // Violet
  '#ec4899', // Magenta Pink
  '#fb923c', // Amber Orange
  '#22d3ee', // Bright Teal
];

function getBaseSignalKey(rawSig) {
  const tok = String(rawSig || '').trim().toLowerCase();
  if (!tok) return '';
  // Strip numeric instance suffix like ema_dual_2, supertrend_2, macd_impulse_2
  return tok.replace(/_\d+$/, '');
}

function resolveSigParam(params, cfg, rawSig, baseSig, key, fallback) {
  const sp = params && typeof params === 'object' ? params : {};
  const c = cfg && typeof cfg === 'object' ? cfg : {};
  if (rawSig && baseSig && rawSig !== baseSig) {
    const suffix = rawSig.slice(baseSig.length); // e.g. "_2"
    const suffixed = `${key}${suffix}`;
    if (sp[suffixed] !== undefined && sp[suffixed] !== null && sp[suffixed] !== '') return sp[suffixed];
    if (key.startsWith(baseSig)) {
      const replaced = rawSig + key.slice(baseSig.length);
      if (sp[replaced] !== undefined && sp[replaced] !== null && sp[replaced] !== '') return sp[replaced];
    }
  }
  if (sp[key] !== undefined && sp[key] !== null && sp[key] !== '') return sp[key];
  if (c[key] !== undefined && c[key] !== null && c[key] !== '') return c[key];
  return fallback;
}

/**
 * Inspects a strategy configuration and extracts ONLY the indicators actually used
 * by that strategy (up to 6 clean overlay specs + 1 oscillator sub-pane).
 */
export function extractStrategyIndicatorSpecs(strategyConfig = {}) {
  const cfg = strategyConfig && typeof strategyConfig === 'object' ? strategyConfig : {};
  const sp = cfg.signal_params && typeof cfg.signal_params === 'object' ? cfg.signal_params : {};

  // Track entry vs exit signal tokens separately so entry_ema_* and exit_ema_* periods resolve accurately
  const entrySignalList = [];
  const exitSignalList = [];
  const allSignalTokens = new Set();

  const collectInto = (arr, target) => {
    if (!Array.isArray(arr)) return;
    for (let i = 0; i < arr.length; i++) {
      const tok = String(arr[i] || '').trim().toLowerCase();
      if (!tok) continue;
      if (target && !target.includes(tok)) target.push(tok);
      allSignalTokens.add(tok);
    }
  };
  collectInto(cfg.enabled_signals, entrySignalList);
  collectInto(cfg.entry_signals, entrySignalList);
  collectInto(cfg.active_signals, entrySignalList);
  collectInto(cfg.required_signals, entrySignalList);
  collectInto(cfg.exit_signals, exitSignalList);

  const hasToken = (re) => {
    for (const tok of allSignalTokens) {
      if (re.test(tok)) return true;
    }
    return false;
  };

  const overlays = [];
  const addedKeys = new Set();
  let paletteIdx = 0;
  const nextColor = () => OVERLAY_PALETTE[paletteIdx++ % OVERLAY_PALETTE.length];

  const addOverlay = (spec) => {
    if (addedKeys.has(spec.id) || overlays.length >= 6) return;
    addedKeys.add(spec.id);
    overlays.push({
      ...spec,
      color: spec.color || nextColor(),
    });
  };

  const addEmaPeriod = (rawPeriod, labelPrefix = 'EMA') => {
    const p = Math.floor(Number(rawPeriod));
    if (!Number.isFinite(p) || p < 2 || p > 500) return;
    addOverlay({
      id: `ema-${p}`,
      type: 'ema',
      period: p,
      label: `${labelPrefix} ${p}`,
    });
  };

  let wantsMacdOscillator = false;
  let macdFast = Number(sp.macd_fast ?? cfg.macd_fast ?? 12) || 12;
  let macdSlow = Number(sp.macd_slow ?? cfg.macd_slow ?? 26) || 26;
  let macdSig = Number(sp.macd_signal ?? cfg.macd_signal ?? 9) || 9;
  let macdPbcSpec = null;
  let wantsErOscillator = Boolean(cfg.er_filter_enabled);
  let erPeriod = Number(cfg.er_filter_period ?? sp.er_period ?? 10) || 10;
  let erThreshold = Number(cfg.er_filter_min_threshold ?? sp.er_min_threshold ?? 0.30);
  if (!Number.isFinite(erThreshold) || erThreshold <= 0) erThreshold = 0.30;

  const inspectSignals = (list, purpose) => {
    for (let i = 0; i < list.length; i++) {
      const rawSig = list[i];
      const base = getBaseSignalKey(rawSig);
      const p = (key, fallback) => resolveSigParam(sp, cfg, rawSig, base, key, fallback);

      // 1. Dual EMA (ema_dual, ema_dual_cross, ema_dual_close, ema_cross, ma_cross, htf_ema)
      if (
        base === 'ema_dual' ||
        base === 'ema_dual_cross' ||
        base === 'ema_dual_close' ||
        /^(ema_?cross|ma_?cross|htf_?ema)$/.test(base)
      ) {
        const fast =
          purpose === 'exit'
            ? p('exit_ema_fast', p('entry_ema_fast', p('ema_fast_period', p('ema_fast', 9))))
            : p('entry_ema_fast', p('exit_ema_fast', p('ema_fast_period', p('ema_fast', 9))));
        const slow =
          purpose === 'exit'
            ? p('exit_ema_slow', p('entry_ema_slow', p('ema_slow_period', p('ema_slow', 21))))
            : p('entry_ema_slow', p('exit_ema_slow', p('ema_slow_period', p('ema_slow', 21))));
        addEmaPeriod(fast);
        if (Number(slow) !== Number(fast)) addEmaPeriod(slow);

        const macdFilter = p('ema_dual_macd_filter', p('ema_macd_filter_enabled', false));
        if (macdFilter === true || macdFilter === 'true') {
          wantsMacdOscillator = true;
          macdFast = Number(p('macd_fast', macdFast)) || macdFast;
          macdSlow = Number(p('macd_slow', macdSlow)) || macdSlow;
          macdSig = Number(p('macd_signal', macdSig)) || macdSig;
        }
        continue;
      }

      // 2. Single EMA (ema_price_cross, ema_close, ema, ema_trend, ema_slope, ema_pullback)
      if (
        base === 'ema_price_cross' ||
        base === 'ema_close' ||
        base === 'ema' ||
        /^ema_(trend|slope|pullback)$/.test(base)
      ) {
        const fallback = p('ema_period', 12);
        const period =
          purpose === 'exit'
            ? p('exit_ema_period', fallback)
            : p('entry_ema_period', fallback);
        addEmaPeriod(period);
        continue;
      }

      // 3. Simple Moving Average (ma, sma)
      if (base === 'ma' || base === 'sma') {
        const period = Math.max(2, Math.floor(Number(p('ma_period', p('sma_period', 20))) || 20));
        addOverlay({
          id: `sma-${period}`,
          type: 'sma',
          period,
          label: `MA ${period}`,
        });
        continue;
      }

      // 4. Supertrend
      if (base === 'supertrend') {
        const period = Math.max(2, Math.floor(Number(p('supertrend_period', 10)) || 10));
        const mult = Number(p('supertrend_multiplier', p('supertrend_mult', 3))) || 3;
        addOverlay({
          id: `st-${period}-${mult}`,
          type: 'supertrend',
          period,
          mult,
          label: `Supertrend (${period},${mult})`,
          color: '#0ecb81',
        });
        continue;
      }

      // 5. Bollinger Bands
      if (base === 'bollinger' || base === 'bb' || base.startsWith('bb_')) {
        const period = Math.max(2, Math.floor(Number(p('bb_period', 20)) || 20));
        const mult = Number(p('bb_std', 2)) || 2;
        addOverlay({
          id: `bb-${period}`,
          type: 'bollinger',
          period,
          mult,
          label: `BB (${period},${mult})`,
          color: '#a855f7',
        });
        continue;
      }

      // 6. VWAP
      if (base === 'vwap' || base.includes('vwap')) {
        addOverlay({ id: 'vwap', type: 'vwap', label: 'VWAP', color: '#eab308' });
        continue;
      }

      // 7. Breakout / Donchian / Prev-Day H/L Channel
      if (
        base === 'breakout_hl' ||
        base === 'htf_breakout' ||
        base === 'prev_day_breakout' ||
        base === 'donchian' ||
        base.includes('compression')
      ) {
        const rawLb =
          base === 'breakout_hl'
            ? p('breakout_lookback', cfg.scan_lookback ?? 10)
            : base === 'htf_breakout' || base === 'prev_day_breakout'
              ? p('htf_breakout_lookback', p('breakout_lookback', 20))
              : p('donchian_period', p('breakout_lookback', 20));
        const period = Math.max(2, Math.min(60, Math.floor(Number(rawLb) || 10)));
        addOverlay({
          id: `donchian-${period}`,
          type: 'donchian',
          period,
          label: `H/L (${period})`,
          color: '#38bdf8',
        });
        continue;
      }

      // 8. Volatility Noise Band (Upper / Anchor / Lower)
      if (base === 'noise_band') {
        const lookback = Math.max(3, Math.min(100, Math.floor(Number(p('noise_band_lookback', 14)) || 14)));
        const multiplier = Math.max(0.2, Math.min(5.0, Number(p('noise_band_multiplier', 1.0)) || 1.0));
        const anchor = String(p('noise_band_anchor', 'day_open') || 'day_open');
        const volMethod = String(p('noise_band_vol_method', 'avg_abs_move') || 'avg_abs_move');
        addOverlay({
          id: `nb-${lookback}-${multiplier}-${anchor}`,
          type: 'noise_band',
          lookback,
          multiplier,
          anchor,
          volMethod,
          label: `Noise Band (${lookback}×${multiplier.toFixed(1)})`,
          color: '#22d3ee',
        });
        continue;
      }

      // 9. Kaufman Efficiency Ratio (ER)
      if (base === 'efficiency_ratio' || base === 'er_filter') {
        wantsErOscillator = true;
        erPeriod = Math.max(2, Math.min(100, Math.floor(Number(p('er_period', erPeriod)) || erPeriod)));
        const rawThr = Number(p('er_min_threshold', erThreshold));
        if (Number.isFinite(rawThr) && rawThr > 0) erThreshold = rawThr;
        continue;
      }

      // 10. Momentum Pullback & EMA Slope overlays
      if (base === 'momentum_pullback') {
        const mpEma = Number(p('mp_ema_period', 20)) || 20;
        addEmaPeriod(mpEma);
        continue;
      }
      if (base === 'ema_slope') {
        const slopeEma = Number(p('ema_slope_period', 50)) || 50;
        addEmaPeriod(slopeEma);
        continue;
      }

      // 11. MACD family (impulse, fade, pbc, divergence, convergence)
      if (base.startsWith('macd')) {
        wantsMacdOscillator = true;
        macdFast = Number(p('macd_fast', macdFast)) || macdFast;
        macdSlow = Number(p('macd_slow', macdSlow)) || macdSlow;
        macdSig = Number(p('macd_signal', macdSig)) || macdSig;
        if (base === 'macd_pbc') {
          const trendEma = Math.max(2, Math.min(500, Math.floor(Number(p('macd_pbc_trend_ema', 50)) || 50)));
          const lookback = Math.max(1, Math.min(100, Math.floor(Number(p('macd_pbc_lookback', 10)) || 10)));
          const maxContinuation = Math.max(1, Math.min(50, Math.floor(Number(p('macd_pbc_max_continuation', 2)) || 2)));
          const rawSide = String(cfg.entry_side || 'BOTH').trim().toUpperCase();
          const entrySide = rawSide === 'LONG' || rawSide === 'SHORT' ? rawSide : 'BOTH';
          addEmaPeriod(trendEma);
          if (!macdPbcSpec || purpose === 'entry') {
            macdPbcSpec = { trendEma, lookback, maxContinuation, entrySide };
          }
        }
        if (base === 'macd_impulse') {
          const engulfMode = String(
            p('macd_impulse_second_candle_engulf', cfg.macd_impulse_second_candle_engulf || 'off') || 'off'
          ).trim().toLowerCase();
          if (engulfMode === 'body' || engulfMode === 'range' || engulfMode === 'close_range') {
            const allowFirstOppRaw = p(
              'macd_impulse_first_candle_engulf_opposite',
              cfg.macd_impulse_first_candle_engulf_opposite ?? false
            );
            const allowFirstAnyRaw = p(
              'macd_impulse_first_candle_engulf_any',
              cfg.macd_impulse_first_candle_engulf_any ?? false
            );
            const allowFirstOpposite = allowFirstOppRaw === true || allowFirstOppRaw === 'true';
            const allowFirstAny = allowFirstAnyRaw === true || allowFirstAnyRaw === 'true';
            const modeShort =
              engulfMode === 'body' ? 'Body' : engulfMode === 'range' ? 'Range' : 'Close>H/L';
            const firstSuffix = allowFirstAny ? '-1any' : allowFirstOpposite ? '-1opp' : '';
            const firstLabelSuffix = allowFirstAny ? ' +1st Any' : allowFirstOpposite ? ' +1st Opp' : '';
            addOverlay({
              id: `macd-2nd-engulf-${engulfMode}${firstSuffix}`,
              type: 'macd_second_engulf',
              mode: engulfMode,
              allowFirstOpposite,
              allowFirstAny,
              fast: macdFast,
              slow: macdSlow,
              signal: macdSig,
              label: `MACD 2nd Engulf (${modeShort}${firstLabelSuffix})`,
              color: '#f59e0b',
            });
          }
        }
      }
    }
  };

  inspectSignals(entrySignalList, 'entry');
  inspectSignals(exitSignalList, 'exit');

  // Standalone strategy-level filter flags (even when not listed in enabled_signals)
  if (cfg.htf_trend_enabled || cfg.ema_cross_enabled) {
    const fast = Number(sp.ema_fast ?? cfg.htf_ema_fast_period ?? cfg.ema_fast ?? 9) || 9;
    const slow = Number(sp.ema_slow ?? cfg.htf_ema_slow_period ?? cfg.ema_slow ?? 21) || 21;
    addEmaPeriod(fast);
    if (slow !== fast) addEmaPeriod(slow);
  }
  if (cfg.supertrend_enabled) {
    const period = Number(sp.supertrend_period ?? cfg.supertrend_period ?? 10) || 10;
    const mult = Number(sp.supertrend_multiplier ?? sp.supertrend_mult ?? cfg.supertrend_multiplier ?? 3) || 3;
    addOverlay({
      id: `st-${period}-${mult}`,
      type: 'supertrend',
      period,
      mult,
      label: `Supertrend (${period},${mult})`,
      color: '#0ecb81',
    });
  }
  if (cfg.bollinger_enabled) {
    const period = Number(sp.bb_period ?? cfg.bb_period ?? 20) || 20;
    const mult = Number(sp.bb_std ?? cfg.bb_std ?? 2) || 2;
    addOverlay({ id: `bb-${period}`, type: 'bollinger', period, mult, label: `BB (${period},${mult})`, color: '#a855f7' });
  }
  if (cfg.vwap_enabled) {
    addOverlay({ id: 'vwap', type: 'vwap', label: 'VWAP', color: '#eab308' });
  }

  // Optional single oscillator sub-pane (only when explicitly used by strategy)
  const erHystEnabled = Boolean(cfg.er_hysteresis_enabled);
  const erDisableThr = Math.max(0.01, Math.min(0.90, Number(cfg.er_hysteresis_disable_threshold ?? 0.25)));
  const clampedErThr = Math.max(0.05, Math.min(0.95, erThreshold));
  const erSpec = wantsErOscillator
    ? {
        id: `er-${erPeriod}`,
        type: 'efficiency_ratio',
        period: erPeriod,
        threshold: clampedErThr,
        hysteresisEnabled: erHystEnabled,
        disableThreshold: Math.min(erDisableThr, clampedErThr - 0.01),
        label: erHystEnabled
          ? `ER (${erPeriod}) ${Math.min(erDisableThr, clampedErThr - 0.01).toFixed(2)}–${clampedErThr.toFixed(2)}`
          : `ER (${erPeriod}) ≥${clampedErThr.toFixed(2)}`,
      }
    : null;

  let oscillator = null;
  if (wantsMacdOscillator || hasToken(/macd/)) {
    oscillator = {
      id: `macd-${macdFast}-${macdSlow}-${macdSig}`,
      type: 'macd',
      fast: macdFast,
      slow: macdSlow,
      signal: macdSig,
      label: macdPbcSpec
        ? `MACD PBC (${macdFast},${macdSlow},${macdSig})`
        : `MACD (${macdFast},${macdSlow},${macdSig})`,
      ...(macdPbcSpec ? { pbc: macdPbcSpec } : {}),
    };
  } else if (hasToken(/\brsi\b|rsi_/)) {
    const period = Number(sp.rsi_period ?? cfg.rsi_period ?? 14) || 14;
    const overbought = Number(sp.rsi_overbought ?? cfg.rsi_overbought ?? 70) || 70;
    const oversold = Number(sp.rsi_oversold ?? cfg.rsi_oversold ?? 30) || 30;
    oscillator = { id: `rsi-${period}`, type: 'rsi', period, overbought, oversold, label: `RSI (${period})` };
  } else if (erSpec) {
    oscillator = erSpec;
  }

  // Fallback: if strategy uses pure price action/momentum with zero configured overlay OR oscillator
  // indicators, provide clean EMA 9 / EMA 21 trend references so the chart still has helpful context.
  if (overlays.length === 0 && !oscillator) {
    addEmaPeriod(9);
    addEmaPeriod(21);
  }

  return { overlays, oscillator, erSpec };
}

/**
 * Computes all overlay & oscillator series for the given candle array and strategy config.
 */
export function computeCandlestickIndicators(candles = [], strategyConfig = {}) {
  const specs = extractStrategyIndicatorSpecs(strategyConfig);
  if (!Array.isArray(candles) || candles.length === 0) {
    return { overlays: [], oscillator: null };
  }
  const len = candles.length;
  const closes = new Array(len);
  for (let i = 0; i < len; i++) {
    closes[i] = Number(candles[i].close);
  }

  const overlays = specs.overlays.map((spec) => {
    if (spec.type === 'ema') {
      return { ...spec, series: computeEMA(closes, spec.period) };
    }
    if (spec.type === 'sma') {
      return { ...spec, series: computeSMA(closes, spec.period) };
    }
    if (spec.type === 'vwap') {
      return { ...spec, series: computeVWAP(candles) };
    }
    if (spec.type === 'bollinger') {
      return { ...spec, ...computeBollinger(closes, spec.period, spec.mult) };
    }
    if (spec.type === 'donchian') {
      return { ...spec, ...computeDonchian(candles, spec.period) };
    }
    if (spec.type === 'supertrend') {
      return { ...spec, ...computeSupertrend(candles, spec.period, spec.mult) };
    }
    if (spec.type === 'noise_band') {
      return {
        ...spec,
        ...computeNoiseBandSeries(candles, {
          anchor: spec.anchor,
          lookback: spec.lookback,
          multiplier: spec.multiplier,
          volMethod: spec.volMethod,
        }),
      };
    }
    if (spec.type === 'macd_second_engulf') {
      return {
        ...spec,
        ...computeMacdSecondEngulfZones(candles, {
          fast: spec.fast,
          slow: spec.slow,
          signal: spec.signal,
          mode: spec.mode,
          allowFirstOpposite: Boolean(spec.allowFirstOpposite),
          allowFirstAny: Boolean(spec.allowFirstAny),
        }),
      };
    }
    return spec;
  });

  let oscillator = null;
  if (specs.oscillator?.type === 'rsi') {
    oscillator = {
      ...specs.oscillator,
      series: computeRSI(closes, specs.oscillator.period),
    };
  } else if (specs.oscillator?.type === 'macd') {
    const macd = computeMACD(closes, specs.oscillator.fast, specs.oscillator.slow, specs.oscillator.signal);
    const pbcStates = specs.oscillator.pbc
      ? computeMacdPbcStates(candles, macd.histogram, specs.oscillator.pbc)
      : null;
    oscillator = {
      ...specs.oscillator,
      ...macd,
      ...(pbcStates ? { pbcStates } : {}),
    };
  } else if (specs.oscillator?.type === 'efficiency_ratio') {
    oscillator = {
      ...specs.oscillator,
      ...computeEfficiencyRatioSeries(closes, specs.oscillator.period),
    };
  }

  return { overlays, oscillator, erSpec: specs.erSpec };
}

/**
 * Finds the nearest candle index for a timestamp via binary search O(log N).
 */
export function findNearestCandleIndex(candles = [], targetTs) {
  const ts = Number(targetTs);
  if (!Array.isArray(candles) || candles.length === 0 || !Number.isFinite(ts) || ts <= 0) return -1;
  let lo = 0;
  let hi = candles.length - 1;
  if (ts <= candles[0].time) return 0;
  if (ts >= candles[hi].time) return hi;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (candles[mid].time <= ts) lo = mid;
    else hi = mid;
  }
  return Math.abs(candles[lo].time - ts) <= Math.abs(candles[hi].time - ts) ? lo : hi;
}

/**
 * Builds clean, non-cluttered price lines and candle-pinned event markers
 * for live trades, closed trades, and entry/exit snapshots.
 */
export function buildTradeChartMarkers({ trade = null, opp = null, candles = [], compareTrade = null } = {}) {
  const levels = [];
  const pins = [];

  const toTs = (v) => {
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v;
    if (typeof v === 'string' && v.trim()) {
      const parsed = Date.parse(v);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
    }
    return null;
  };

  const toPosNum = (v) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : null;
  };

  if (trade) {
    const dirRaw = String(trade.direction || trade.side || 'LONG').toUpperCase();
    const isLong = dirRaw === 'LONG' || dirRaw === 'BUY';
    const entryPrice = toPosNum(trade.entry_price ?? trade.entryPrice ?? trade.price);
    const exitPrice = toPosNum(trade.exit_price ?? trade.exitPrice);
    const activeSl = toPosNum(trade.current_sl ?? trade.sl_price ?? trade.stop_loss ?? trade.sl);
    const initialSl = toPosNum(trade.initial_sl ?? trade.initialSl);
    const tpPrice = toPosNum(trade.tp_price ?? trade.take_profit ?? trade.tp);
    const markPrice = !exitPrice ? toPosNum(trade.mark_price ?? trade.current_price ?? trade.markPrice) : null;

    const entryTs = toTs(trade.entry_ts_ms ?? trade.entry_ts ?? trade.created_at ?? trade.timestamp);
    const exitTs = toTs(trade.exit_ts_ms ?? trade.exit_ts ?? trade.closed_at);

    if (entryPrice) {
      levels.push({ id: 'entry', label: 'Entry', price: entryPrice, color: '#6366f1', dashed: true });
      const idx = entryTs ? findNearestCandleIndex(candles, entryTs) : Math.max(0, candles.length - 1);
      if (idx >= 0) {
        pins.push({
          id: 'entry-pin',
          kind: 'entry',
          index: idx,
          price: entryPrice,
          isLong,
          label: isLong ? 'LONG' : 'SHORT',
          color: isLong ? '#10b981' : '#f43f5e',
          timestamp: entryTs || candles[idx]?.time,
        });
      }
    }

    if (exitPrice) {
      const pnlVal = Number(trade.pnl || 0);
      const exitColor = pnlVal >= 0 ? '#10b981' : '#f43f5e';
      const reasonShort = String(trade.exit_reason || 'EXIT').replace(/_/g, ' ').slice(0, 12);
      levels.push({ id: 'exit', label: 'Exit', price: exitPrice, color: exitColor, dashed: true });
      const idx = exitTs ? findNearestCandleIndex(candles, exitTs) : Math.max(0, candles.length - 1);
      if (idx >= 0) {
        pins.push({
          id: 'exit-pin',
          kind: 'exit',
          index: idx,
          price: exitPrice,
          isLong: !isLong,
          label: reasonShort,
          color: exitColor,
          timestamp: exitTs || candles[idx]?.time,
        });
      }
    }

    if (activeSl) {
      levels.push({ id: 'sl', label: 'SL', price: activeSl, color: '#f43f5e', dashed: true });
    }
    if (initialSl && (!activeSl || Math.abs(initialSl - activeSl) / activeSl > 0.0005)) {
      levels.push({ id: 'init-sl', label: 'Init SL', price: initialSl, color: '#94a3b8', dashed: true, subtle: true });
    }
    if (tpPrice) {
      levels.push({ id: 'tp', label: 'TP', price: tpPrice, color: '#a855f7', dashed: true });
    }
    if (markPrice) {
      levels.push({ id: 'mark', label: 'Mark', price: markPrice, color: '#f8fafc', dashed: false, subtle: true });
    }
  } else if (opp) {
    const oppPrice = toPosNum(opp.price ?? opp.current_price ?? opp.mark_price);
    const estSl = toPosNum(opp.sl_price ?? opp.estimated_sl ?? opp.stop_loss);
    const estTp = toPosNum(opp.tp_price ?? opp.estimated_tp ?? opp.take_profit);
    const sigTs = toTs(opp.snapshot_ts ?? opp.ts ?? opp.timestamp);
    if (oppPrice) {
      levels.push({ id: 'spot', label: 'Spot', price: oppPrice, color: '#6366f1', dashed: true });
      const idx = sigTs ? findNearestCandleIndex(candles, sigTs) : Math.max(0, candles.length - 1);
      if (idx >= 0 && (opp.is_snapshot || opp.signal_triggered || opp.ready)) {
        const isLong = String(opp.direction || opp.side || 'LONG').toUpperCase() !== 'SHORT';
        pins.push({
          id: 'signal-pin',
          kind: 'signal',
          index: idx,
          price: oppPrice,
          isLong,
          label: opp.is_snapshot ? 'SNAP' : 'SIG',
          color: '#6366f1',
          timestamp: sigTs || candles[idx]?.time,
        });
      }
    }
    if (estSl) {
      levels.push({ id: 'sl', label: 'Est SL', price: estSl, color: '#f43f5e', dashed: true });
    }
    if (estTp) {
      levels.push({ id: 'tp', label: 'Est TP', price: estTp, color: '#a855f7', dashed: true });
    }
  }

  // What-If Counterfactual Diff Overlay (dashed violet levels + diamond/skip pins)
  if (compareTrade && typeof compareTrade === 'object') {
    const altStatus = compareTrade.status || 'modified';
    const altDirRaw = String(compareTrade.direction || compareTrade.side || trade?.direction || 'LONG').toUpperCase();
    const altIsLong = altDirRaw === 'LONG' || altDirRaw === 'BUY';
    const altEntryPrice = toPosNum(compareTrade.entry_price ?? compareTrade.entryPrice);
    const altExitPrice = toPosNum(compareTrade.exit_price ?? compareTrade.exitPrice);
    const altSl = toPosNum(compareTrade.sl_price ?? compareTrade.initial_sl);
    const altTp = toPosNum(compareTrade.tp_price);
    const altEntryTs = toTs(compareTrade.entry_ts ?? compareTrade.entry_ts_ms ?? trade?.entry_ts_ms ?? trade?.entry_ts);
    const altExitTs = toTs(compareTrade.exit_ts ?? compareTrade.exit_ts_ms ?? trade?.exit_ts_ms ?? trade?.exit_ts);

    const actualEntryPrice = toPosNum(trade?.entry_price ?? trade?.price);
    const actualExitPrice = toPosNum(trade?.exit_price);
    const actualEntryTs = toTs(trade?.entry_ts_ms ?? trade?.entry_ts);
    const actualExitTs = toTs(trade?.exit_ts_ms ?? trade?.exit_ts);

    if (altStatus === 'skipped') {
      const skipIdx = altEntryTs ? findNearestCandleIndex(candles, altEntryTs) : Math.max(0, candles.length - 1);
      if (skipIdx >= 0) {
        pins.push({
          id: 'alt-skip-pin',
          kind: 'alt-skip',
          index: skipIdx,
          price: altEntryPrice || actualEntryPrice || candles[skipIdx]?.close,
          isLong: !altIsLong,
          label: 'ALT SKIP',
          color: '#a78bfa',
          timestamp: altEntryTs || candles[skipIdx]?.time,
        });
      }
    } else if (altStatus === 'modified') {
      const entryChanged =
        altEntryPrice &&
        (!actualEntryPrice ||
          Math.abs(altEntryPrice - actualEntryPrice) / actualEntryPrice > 0.0003 ||
          (altEntryTs && actualEntryTs && Math.abs(altEntryTs - actualEntryTs) > 60000));
      if (entryChanged) {
        levels.push({ id: 'alt-entry', label: 'Alt Entry', price: altEntryPrice, color: '#a78bfa', dashed: true });
        const idx = altEntryTs ? findNearestCandleIndex(candles, altEntryTs) : Math.max(0, candles.length - 1);
        if (idx >= 0) {
          pins.push({
            id: 'alt-entry-pin',
            kind: 'alt-entry',
            index: idx,
            price: altEntryPrice,
            isLong: altIsLong,
            label: altIsLong ? 'ALT LONG' : 'ALT SHORT',
            color: '#a78bfa',
            timestamp: altEntryTs || candles[idx]?.time,
          });
        }
      }

      const exitChanged =
        altExitPrice &&
        (!actualExitPrice ||
          Math.abs(altExitPrice - actualExitPrice) / actualExitPrice > 0.0003 ||
          (altExitTs && actualExitTs && Math.abs(altExitTs - actualExitTs) > 60000));
      if (exitChanged) {
        const shortLbl = compareTrade.label ? `Alt ${String(compareTrade.label).slice(0, 10)}` : 'Alt Exit';
        levels.push({ id: 'alt-exit', label: shortLbl, price: altExitPrice, color: '#a78bfa', dashed: true });
        const idx = altExitTs ? findNearestCandleIndex(candles, altExitTs) : Math.max(0, candles.length - 1);
        if (idx >= 0) {
          pins.push({
            id: 'alt-exit-pin',
            kind: 'alt-exit',
            index: idx,
            price: altExitPrice,
            isLong: !altIsLong,
            label: shortLbl.toUpperCase(),
            color: '#a78bfa',
            timestamp: altExitTs || candles[idx]?.time,
          });
        }
      }

      if (altSl) {
        levels.push({ id: 'alt-sl', label: 'Alt SL', price: altSl, color: '#c084fc', dashed: true, subtle: true });
      }
      if (altTp) {
        levels.push({ id: 'alt-tp', label: 'Alt TP', price: altTp, color: '#c084fc', dashed: true, subtle: true });
      }
    }
  }

  return { levels, pins };
}

const MACD_PATTERN_LABELS = {
  bullish_regular: { label: 'Bullish Regular Divergence', shortLabel: 'Bull Reg' },
  bearish_regular: { label: 'Bearish Regular Divergence', shortLabel: 'Bear Reg' },
  bullish_hidden: { label: 'Bullish Hidden Divergence', shortLabel: 'Bull Hid' },
  bearish_hidden: { label: 'Bearish Hidden Divergence', shortLabel: 'Bear Hid' },
  bullish_convergence: { label: 'Bullish MACD Convergence', shortLabel: 'Bull Conv' },
  bearish_convergence: { label: 'Bearish MACD Convergence', shortLabel: 'Bear Conv' },
};

function clampNum(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Pure, deterministic O(N) MACD Divergence & Convergence detector and 0-100 scorer.
 * Mirrors backend `macd_divergence.ts` so charts and on-demand rankers stay 100% consistent.
 */
export function detectMacdDivConvPattern(candles = [], macdData = null, opts = {}) {
  const n = Array.isArray(candles) ? candles.length : 0;
  if (n < 28) return null;

  const series =
    macdData && Array.isArray(macdData.macdLine) && macdData.macdLine.length === n
      ? macdData
      : computeMACD(
          candles.map((c) => Number(c.close)),
          Number(opts.fast) || 12,
          Number(opts.slow) || 26,
          Number(opts.signal) || 9
        );

  const { macdLine, histogram } = series;
  if (!Array.isArray(macdLine) || !Array.isArray(histogram) || macdLine.length !== n) return null;

  const mode = String(opts.mode || 'all').trim().toLowerCase();
  const pivotW = clampNum(Math.floor(Number(opts.pivotWindow) || 3), 2, 5);
  const lookback = clampNum(Math.floor(Number(opts.lookbackBars) || 64), 30, 140);
  const preferredSide = opts.preferredSide || 'BOTH';

  const lastIdx = n - 1;
  const startIdx = Math.max(pivotW, n - lookback);
  const maxPivotIdx = lastIdx - pivotW;
  if (maxPivotIdx <= startIdx + 4) return null;

  let macdAbsSum = 0;
  let macdValidCount = 0;
  for (let i = startIdx; i <= lastIdx; i++) {
    const m = macdLine[i];
    if (m !== null && m !== undefined && Number.isFinite(m)) {
      macdAbsSum += Math.abs(m);
      macdValidCount++;
    }
  }
  if (macdValidCount < 15) return null;
  const macdScale = Math.max(1e-10, macdAbsSum / macdValidCount);

  const swingLows = [];
  const swingHighs = [];
  for (let i = startIdx; i <= maxPivotIdx; i++) {
    const mi = macdLine[i];
    const hiVal = histogram[i];
    if (mi === null || mi === undefined || !Number.isFinite(mi)) continue;
    if (hiVal === null || hiVal === undefined || !Number.isFinite(hiVal)) continue;

    const lo = candles[i].low;
    const hi = candles[i].high;
    let isLow = true;
    let isHigh = true;
    for (let k = 1; k <= pivotW; k++) {
      if (candles[i - k].low <= lo || candles[i + k].low < lo) isLow = false;
      if (candles[i - k].high >= hi || candles[i + k].high > hi) isHigh = false;
      if (!isLow && !isHigh) break;
    }
    if (isLow) swingLows.push(i);
    if (isHigh) swingHighs.push(i);
  }

  const allowRegular = mode === 'all' || mode === 'both' || mode === 'regular';
  const allowHidden = mode === 'all' || mode === 'both' || mode === 'hidden';
  const allowConvergence = mode === 'all' || mode === 'convergence';

  const latestHist = Number.isFinite(histogram[lastIdx]) ? histogram[lastIdx] : 0;
  const prevHist = Number.isFinite(histogram[lastIdx - 1]) ? histogram[lastIdx - 1] : latestHist;

  const candidates = [];

  const scoreDivergence = (p1Idx, p2Idx, pattern, category, direction) => {
    const spanBars = p2Idx - p1Idx;
    const barsAgo = lastIdx - p2Idx;
    if (spanBars < 5 || spanBars > 55 || barsAgo > 14) return;

    const c1 = candles[p1Idx];
    const c2 = candles[p2Idx];
    const price1 = direction === 'LONG' ? c1.low : c1.high;
    const price2 = direction === 'LONG' ? c2.low : c2.high;
    const m1 = macdLine[p1Idx];
    const m2 = macdLine[p2Idx];
    const h1 = histogram[p1Idx];
    const h2 = histogram[p2Idx];
    if (!Number.isFinite(m1) || !Number.isFinite(m2) || price1 <= 0) return;

    const priceDeltaPct = ((price2 - price1) / price1) * 100;
    const macdDeltaNorm = (m2 - m1) / macdScale;

    const priceMag = Math.min(1, Math.abs(priceDeltaPct) / 2.2);
    const macdMag = Math.min(1, Math.abs(macdDeltaNorm) / 1.15);
    const slopePts = Math.round(clampNum((priceMag * 0.42 + macdMag * 0.58) * 35, 8, 35));

    let crossedZero = false;
    for (let j = p1Idx + 1; j < p2Idx; j++) {
      const mj = macdLine[j];
      if (mj === null || mj === undefined || !Number.isFinite(mj)) continue;
      if ((m1 < 0 && mj > 0) || (m1 > 0 && mj < 0)) {
        crossedZero = true;
        break;
      }
    }
    const histImproving =
      direction === 'LONG' ? latestHist > prevHist || latestHist > h2 : latestHist < prevHist || latestHist < h2;
    const histFlipped = direction === 'LONG' ? latestHist > 0 && h2 < 0 : latestHist < 0 && h2 > 0;
    const confirmPts = Math.round(
      clampNum((histImproving ? 12 : 4) + (histFlipped ? 7 : 0) + (crossedZero ? 6 : 2), 4, 25)
    );

    const effectiveAge = Math.max(0, barsAgo - pivotW);
    const freshnessPts = Math.round(clampNum(25 - effectiveAge * 2.4, 5, 25));

    let spacingPts = 15;
    if (spanBars < 8) spacingPts = Math.round(8 + ((spanBars - 5) / 3) * 7);
    else if (spanBars > 34) spacingPts = Math.round(clampNum(15 - ((spanBars - 34) / 21) * 8, 6, 15));

    const score = clampNum(slopePts + confirmPts + freshnessPts + spacingPts, 0, 100);
    const meta = MACD_PATTERN_LABELS[pattern];

    candidates.push({
      pattern,
      category,
      direction,
      score,
      breakdown: {
        slope: slopePts,
        confirmation: confirmPts,
        freshness: freshnessPts,
        spacing: spacingPts,
      },
      pivot1: { index: p1Idx, time: c1.time, price: price1, macd: m1, histogram: h1 },
      pivot2: { index: p2Idx, time: c2.time, price: price2, macd: m2, histogram: h2 },
      barsAgo,
      spanBars,
      priceDeltaPct: Number(priceDeltaPct.toFixed(2)),
      macdDeltaNorm: Number(macdDeltaNorm.toFixed(2)),
      crossedZero,
      label: meta.label,
      shortLabel: meta.shortLabel,
      description: `${meta.shortLabel} (${score}/100): Price ${priceDeltaPct >= 0 ? '+' : ''}${priceDeltaPct.toFixed(2)}% vs MACD ${macdDeltaNorm >= 0 ? '+' : ''}${macdDeltaNorm.toFixed(2)}σ across ${spanBars} bars (${barsAgo}b ago)`,
    });
  };

  if ((preferredSide === 'BOTH' || preferredSide === 'LONG') && swingLows.length >= 2) {
    const p2Idx = swingLows[swingLows.length - 1];
    const startCheck = Math.max(0, swingLows.length - 4);
    for (let k = swingLows.length - 2; k >= startCheck; k--) {
      const p1Idx = swingLows[k];
      const p1 = candles[p1Idx].low;
      const p2 = candles[p2Idx].low;
      const m1 = macdLine[p1Idx];
      const m2 = macdLine[p2Idx];
      if (!Number.isFinite(m1) || !Number.isFinite(m2)) continue;
      if (allowRegular && p2 < p1 * 0.9992 && m2 > m1 + macdScale * 0.08 && m1 < macdScale * 0.25) {
        scoreDivergence(p1Idx, p2Idx, 'bullish_regular', 'regular', 'LONG');
      }
      if (allowHidden && p2 > p1 * 1.0008 && m2 < m1 - macdScale * 0.08) {
        scoreDivergence(p1Idx, p2Idx, 'bullish_hidden', 'hidden', 'LONG');
      }
    }
  }

  if ((preferredSide === 'BOTH' || preferredSide === 'SHORT') && swingHighs.length >= 2) {
    const p2Idx = swingHighs[swingHighs.length - 1];
    const startCheck = Math.max(0, swingHighs.length - 4);
    for (let k = swingHighs.length - 2; k >= startCheck; k--) {
      const p1Idx = swingHighs[k];
      const p1 = candles[p1Idx].high;
      const p2 = candles[p2Idx].high;
      const m1 = macdLine[p1Idx];
      const m2 = macdLine[p2Idx];
      if (!Number.isFinite(m1) || !Number.isFinite(m2)) continue;
      if (allowRegular && p2 > p1 * 1.0008 && m2 < m1 - macdScale * 0.08 && m1 > -macdScale * 0.25) {
        scoreDivergence(p1Idx, p2Idx, 'bearish_regular', 'regular', 'SHORT');
      }
      if (allowHidden && p2 < p1 * 0.9992 && m2 > m1 + macdScale * 0.08) {
        scoreDivergence(p1Idx, p2Idx, 'bearish_hidden', 'hidden', 'SHORT');
      }
    }
  }

  if (allowConvergence && n >= 24) {
    const win = Math.min(20, Math.floor((lastIdx - startIdx) * 0.5));
    if (win >= 6) {
      const midIdx = lastIdx - win;
      const earlyStart = Math.max(startIdx, midIdx - win);
      let earlyHistAbs = 0;
      let lateHistAbs = 0;
      let earlyRange = 0;
      let lateRange = 0;
      let earlyCnt = 0;
      let lateCnt = 0;
      for (let i = earlyStart; i < midIdx; i++) {
        if (Number.isFinite(histogram[i])) {
          earlyHistAbs += Math.abs(histogram[i]);
          earlyRange += (candles[i].high - candles[i].low) / Math.max(1e-9, candles[i].close);
          earlyCnt++;
        }
      }
      for (let i = midIdx; i <= lastIdx; i++) {
        if (Number.isFinite(histogram[i])) {
          lateHistAbs += Math.abs(histogram[i]);
          lateRange += (candles[i].high - candles[i].low) / Math.max(1e-9, candles[i].close);
          lateCnt++;
        }
      }
      if (earlyCnt >= 4 && lateCnt >= 4) {
        const avgEarlyH = earlyHistAbs / earlyCnt;
        const avgLateH = lateHistAbs / lateCnt;
        const avgEarlyR = earlyRange / earlyCnt;
        const avgLateR = lateRange / lateCnt;
        const histCompression = avgEarlyH > 0 ? 1 - avgLateH / avgEarlyH : 0;
        const rangeCompression = avgEarlyR > 0 ? 1 - avgLateR / avgEarlyR : 0;
        const lastMacd = Number.isFinite(macdLine[lastIdx]) ? macdLine[lastIdx] : 0;
        const macdNearZero = Math.abs(lastMacd) <= macdScale * 0.65;

        if (histCompression >= 0.22 && rangeCompression >= 0.1 && macdNearZero) {
          const direction = latestHist >= prevHist ? 'LONG' : 'SHORT';
          if (preferredSide === 'BOTH' || preferredSide === direction) {
            const pattern = direction === 'LONG' ? 'bullish_convergence' : 'bearish_convergence';
            const slopePts = Math.round(clampNum((histCompression * 0.65 + rangeCompression * 0.35) * 42, 10, 35));
            const confirmPts = Math.round(
              clampNum(
                (1 - Math.abs(lastMacd) / (macdScale * 0.8)) * 16 + (Math.abs(latestHist) < avgEarlyH * 0.45 ? 9 : 4),
                6,
                25
              )
            );
            const freshnessPts = 22;
            const spacingPts = 12;
            const score = clampNum(slopePts + confirmPts + freshnessPts + spacingPts, 0, 100);
            const meta = MACD_PATTERN_LABELS[pattern];
            const p1Idx = earlyStart;
            const p2Idx = lastIdx;
            const c1 = candles[p1Idx];
            const c2 = candles[p2Idx];
            candidates.push({
              pattern,
              category: 'convergence',
              direction,
              score,
              breakdown: {
                slope: slopePts,
                confirmation: confirmPts,
                freshness: freshnessPts,
                spacing: spacingPts,
              },
              pivot1: { index: p1Idx, time: c1.time, price: c1.close, macd: macdLine[p1Idx], histogram: histogram[p1Idx] },
              pivot2: { index: p2Idx, time: c2.time, price: c2.close, macd: macdLine[p2Idx], histogram: histogram[p2Idx] },
              barsAgo: 0,
              spanBars: p2Idx - p1Idx,
              priceDeltaPct: Number((((c2.close - c1.close) / Math.max(1e-9, c1.close)) * 100).toFixed(2)),
              macdDeltaNorm: Number((((macdLine[p2Idx] ?? 0) - (macdLine[p1Idx] ?? 0)) / macdScale).toFixed(2)),
              crossedZero: false,
              label: meta.label,
              shortLabel: meta.shortLabel,
              description: `${meta.shortLabel} (${score}/100): Histogram compressed ${Math.round(histCompression * 100)}% toward zero line over ${p2Idx - p1Idx} bars`,
            });
          }
        }
      }
    }
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.score - a.score || a.barsAgo - b.barsAgo);
  return candidates[0];
}

/**
 * Merges newly fetched older candles in front of existing candles with strict deduplication,
 * ascending time order, and bounded capacity while returning exact `addedCount` so the visible
 * viewport and active drag/pinch gestures shift seamlessly with zero visual jump.
 */
export function mergePrependCandles(olderCandles = [], existingCandles = [], maxCandles = 1500) {
  const safeExisting = Array.isArray(existingCandles) ? existingCandles : [];
  const safeOlder = Array.isArray(olderCandles) ? olderCandles : [];
  if (safeOlder.length === 0) {
    return { candles: safeExisting, addedCount: 0, reachedCap: safeExisting.length >= maxCandles };
  }
  if (safeExisting.length >= maxCandles) {
    return { candles: safeExisting, addedCount: 0, reachedCap: true };
  }

  const existingTimes = new Set();
  const earliestExisting = safeExisting.length > 0 ? Number(safeExisting[0].time) : Infinity;
  for (let i = 0; i < safeExisting.length; i++) {
    existingTimes.add(Number(safeExisting[i].time));
  }

  const dedupedOlder = [];
  const seenOlder = new Set();
  for (let i = 0; i < safeOlder.length; i++) {
    const c = safeOlder[i];
    if (!c) continue;
    const t = Number(c.time);
    const o = Number(c.open);
    const h = Number(c.high);
    const l = Number(c.low);
    const cl = Number(c.close);
    if (
      !Number.isFinite(t) ||
      t <= 0 ||
      t >= earliestExisting ||
      existingTimes.has(t) ||
      seenOlder.has(t) ||
      !Number.isFinite(o) ||
      o <= 0 ||
      !Number.isFinite(h) ||
      !Number.isFinite(l) ||
      !Number.isFinite(cl)
    ) {
      continue;
    }
    seenOlder.add(t);
    dedupedOlder.push({
      time: t,
      open: o,
      high: h,
      low: l,
      close: cl,
      volume: Number(c.volume || 0),
    });
  }

  if (dedupedOlder.length === 0) {
    return { candles: safeExisting, addedCount: 0, reachedCap: false };
  }

  dedupedOlder.sort((a, b) => a.time - b.time);

  const remainingCapacity = Math.max(0, maxCandles - safeExisting.length);
  const slicedOlder =
    dedupedOlder.length > remainingCapacity
      ? dedupedOlder.slice(dedupedOlder.length - remainingCapacity)
      : dedupedOlder;

  const merged = slicedOlder.concat(safeExisting);
  return {
    candles: merged,
    addedCount: slicedOlder.length,
    reachedCap: merged.length >= maxCandles,
  };
}

/**
 * Reserves subtle Binance/Bybit-style right-side whitespace proportional to visible bar count.
 */
export function computeRightPadBars(span) {
  const safeSpan = Math.max(1, Number(span) || 1);
  return Math.max(4, Math.min(8, Math.round(safeSpan * 0.09)));
}

/**
 * Clamps a continuous floating-point viewport `{ start, span }` cleanly to [0, totalBars].
 */
export function clampFloatViewport({ start = 0, span = 75, totalBars = 0, minSpan = 12 } = {}) {
  const safeTotal = Math.max(0, Math.floor(Number(totalBars) || 0));
  if (safeTotal === 0) return { start: 0, span: 0 };
  const effectiveMin = Math.min(Math.max(1, minSpan), safeTotal);
  const clampedSpan = Math.max(effectiveMin, Math.min(safeTotal, Number(span) || effectiveMin));
  const maxStart = Math.max(0, safeTotal - clampedSpan);
  const clampedStart = Math.max(0, Math.min(maxStart, Number(start) || 0));
  return { start: clampedStart, span: clampedSpan };
}

/**
 * Computes a sub-pixel cursor-anchored zoom viewport so the hovered candle/coordinate
 * remains pixel-locked under the cursor or pinch midpoint.
 */
export function computeAnchoredFloatZoom({
  currentStart = 0,
  currentSpan = 75,
  nextSpan = 75,
  anchorRatio = 0.5,
  totalBars = 0,
  panDeltaBars = 0,
  minSpan = 12,
} = {}) {
  const safeTotal = Math.max(0, Math.floor(Number(totalBars) || 0));
  if (safeTotal === 0) return { start: 0, span: 0 };
  const clampedCurrent = clampFloatViewport({ start: currentStart, span: currentSpan, totalBars: safeTotal, minSpan });
  const clampedNext = clampFloatViewport({ start: 0, span: nextSpan, totalBars: safeTotal, minSpan });

  const oldEffective = clampedCurrent.span + computeRightPadBars(clampedCurrent.span);
  const newEffective = clampedNext.span + computeRightPadBars(clampedNext.span);
  const ratio = Math.max(0, Math.min(1, Number.isFinite(anchorRatio) ? anchorRatio : 0.5));
  const cursorIdx = clampedCurrent.start + ratio * oldEffective - 0.5;
  const rawStart = cursorIdx + 0.5 - ratio * newEffective + (Number(panDeltaBars) || 0);

  return clampFloatViewport({
    start: rawStart,
    span: clampedNext.span,
    totalBars: safeTotal,
    minSpan,
  });
}

/**
 * Resolves vertical collisions among right-axis badges inside `[minY, maxY]` using a
 * bounded bidirectional sweep so clustered levels near top/bottom edges never stack.
 */
export function resolveVerticalBadgePositions(items = [], minY = 0, maxY = 400, gap = 3) {
  if (!Array.isArray(items) || items.length === 0) return [];
  const safeMin = Number(minY) || 0;
  const safeMax = Math.max(safeMin + 20, Number(maxY) || safeMin + 20);
  const safeGap = Math.max(0, Number(gap) || 0);

  const sorted = items
    .map((item, idx) => ({
      ...item,
      origOrder: idx,
      halfH: Math.max(4, Number(item.halfH) || 7),
      y: Math.max(
        safeMin + Math.max(4, Number(item.halfH) || 7),
        Math.min(safeMax - Math.max(4, Number(item.halfH) || 7), Number(item.y) || 0)
      ),
    }))
    .sort((a, b) => a.y - b.y || (b.priority || 0) - (a.priority || 0) || a.origOrder - b.origOrder);

  // Pass 1: push overlapping lower badges downward
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    const minAllowed = prev.y + prev.halfH + curr.halfH + safeGap;
    if (curr.y < minAllowed) {
      curr.y = minAllowed;
    }
  }

  // Pass 2: clamp bottom boundary and cascade upward so bottom-clustered badges separate cleanly
  const last = sorted[sorted.length - 1];
  last.y = Math.min(safeMax - last.halfH, last.y);
  for (let i = sorted.length - 2; i >= 0; i--) {
    const next = sorted[i + 1];
    const curr = sorted[i];
    const maxAllowed = next.y - (next.halfH + curr.halfH + safeGap);
    if (curr.y > maxAllowed) {
      curr.y = maxAllowed;
    }
  }

  // Pass 3: enforce top ceiling fallback
  sorted[0].y = Math.max(safeMin + sorted[0].halfH, sorted[0].y);
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const curr = sorted[i];
    const minAllowed = prev.y + prev.halfH + curr.halfH + safeGap;
    if (curr.y < minAllowed) {
      curr.y = Math.min(safeMax - curr.halfH, minAllowed);
    }
  }

  return sorted;
}

