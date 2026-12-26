import { Candle } from './kline_store.service';
import { findLatestEmaDualCross } from './macd_pullback_limit';
import {
  computeEfficiencyRatio,
  computeNoiseBand,
  EfficiencyRatioResult,
  NoiseBandResult,
  EfficiencyRatioMode,
  NoiseBandAnchor,
  NoiseBandVolMethod,
  NoiseBandMode,
} from './efficiency-noise.util';
import { SignalEngineCaches, SignalEngineContext } from './signal-engine.types';

export function calculateSMA(
  ctx: SignalEngineContext,
  candles: any[],
  start: number,
  end: number,
  symbol?: string,
  interval?: string,
  period?: number,
): number {
  const count = end - start;
  if (count <= 0) return 0;

  const isCompletedUpdate = end === candles.length - 1;
  const isBacktestKey = Boolean(symbol && symbol.startsWith('__bt__:'));
  const stableKey = (symbol && !isBacktestKey && interval && period && isCompletedUpdate)
    ? `${symbol}:${interval}:${period}`
    : null;
  if (stableKey) {
    const targetCandle = candles[end - 1];
    const stable = ctx.caches.smaStableCache.get(stableKey);
    if (stable && stable.time === targetCandle.time && stable.count === count) {
      return stable.value;
    }
  }

  let sum = 0;
  for (let i = start; i < end; i++) {
    sum += candles[i].close;
  }
  const sma = sum / count;

  if (stableKey) {
    const targetCandle = candles[end - 1];
    ctx.caches.smaStableCache.set(stableKey, {
      time: targetCandle.time,
      value: sma,
      count,
    });

    if (ctx.caches.smaStableCache.size > 1000) {
      const iter = ctx.caches.smaStableCache.keys();
      for (let i = 0; i < 100; i++) {
        const next = iter.next();
        if (next.done) break;
        ctx.caches.smaStableCache.delete(next.value);
      }
    }
  }

  return sma;
}

export function calculateEMAAt(
  ctx: SignalEngineContext,
  candles: any[],
  index: number,
  period: number,
  interval: string,
  symbol?: string,
  _metric?: string,
): { value: number; insufficientData: boolean } {
  const len = index + 1;
  if (len <= 0) return { value: 0, insufficientData: true };

  const firstCandleTime = candles[0]?.time ?? 0;
  const targetCandle = candles[index];
  const isBacktestKey = Boolean(symbol && symbol.startsWith('__bt__:'));
  const cacheKey = symbol
    ? `${symbol}:${interval}:${period}:${firstCandleTime}:${targetCandle.time}:${targetCandle.close}:${len}`
    : null;
  if (cacheKey) {
    const cached = ctx.caches.emaCache.get(cacheKey);
    if (cached) return cached;
  }

  const insufficientData = len < period * 2;
  const minNeeded = period + 1;

  if (len < minNeeded) {
    const res = { value: calculateSMA(ctx, candles, 0, len), insufficientData: true };
    if (cacheKey) {
      if (ctx.caches.emaCache.size >= 1000 && !ctx.caches.emaCache.has(cacheKey)) {
        const iter = ctx.caches.emaCache.keys();
        for (let i = 0; i < 100; i++) {
          const key = iter.next().value;
          if (key !== undefined) ctx.caches.emaCache.delete(key);
        }
      }
      ctx.caches.emaCache.set(cacheKey, res);
    }
    return res;
  }

  let multiplier = ctx.caches.multiplierCache.get(period);
  if (multiplier === undefined) {
    multiplier = 2 / (period + 1);
    ctx.caches.multiplierCache.set(period, multiplier);
  }

  let ema = 0;

  const isLiveUpdate = index === candles.length - 1;
  const isCompletedUpdate = index === candles.length - 2;
  const stableKey = (symbol && !isBacktestKey) ? `${symbol}:${interval}:${period}` : null;
  const stable = (stableKey && (isLiveUpdate || isCompletedUpdate))
    ? ctx.caches.emaStableCache.get(stableKey)
    : null;

  if (isLiveUpdate && stable && stable.time === candles[index - 1].time && stable.count === index) {
    ema = stable.value + multiplier * (targetCandle.close - stable.value);
    return { value: ema, insufficientData };
  } else if (isCompletedUpdate && stable && stable.time === targetCandle.time && stable.count === len) {
    ema = stable.value;
  } else {
    ema = calculateSMA(ctx, candles, 0, period);
    for (let i = period; i < len; i++) {
      ema += multiplier * (candles[i].close - ema);
    }

    if (stableKey && index === candles.length - 2) {
      ctx.caches.emaStableCache.set(stableKey, {
        time: targetCandle.time,
        value: ema,
        count: len,
      });
      if (ctx.caches.emaStableCache.size > 1000) {
        const iter = ctx.caches.emaStableCache.keys();
        for (let i = 0; i < 100; i++) {
          const next = iter.next();
          if (next.done) break;
          ctx.caches.emaStableCache.delete(next.value);
        }
      }
    }
  }

  const result = { value: ema, insufficientData };
  if (cacheKey && !isLiveUpdate) {
    if (ctx.caches.emaCache.size >= 1000 && !ctx.caches.emaCache.has(cacheKey)) {
      const iter = ctx.caches.emaCache.keys();
      for (let i = 0; i < 100; i++) {
        const next = iter.next();
        if (next.done) break;
        ctx.caches.emaCache.delete(next.value);
      }
    }
    ctx.caches.emaCache.set(cacheKey, result);
  }
  return result;
}

export function calculateEMALastTwoAt(
  ctx: SignalEngineContext,
  candles: any[],
  index: number,
  period: number,
  interval: string,
  symbol?: string,
): { values: [number, number]; insufficientData: boolean } | null {
  const len = index + 1;
  if (len < period + 1) return null;

  const firstCandleTime = candles[0]?.time ?? 0;
  const targetCandle = candles[index];
  const isBacktestKey = Boolean(symbol && symbol.startsWith('__bt__:'));
  const cacheKey = symbol
    ? `${symbol}:${interval}:${period}:${firstCandleTime}:${targetCandle.time}:${targetCandle.close}:${len}:dual`
    : null;
  if (cacheKey) {
    const cached = ctx.caches.emaDualCache.get(cacheKey);
    if (cached) return cached;
  }

  const insufficientData = len < period * 2;

  let multiplier = ctx.caches.multiplierCache.get(period);
  if (multiplier === undefined) {
    multiplier = 2 / (period + 1);
    ctx.caches.multiplierCache.set(period, multiplier);
  }

  let prevEma = 0;
  let ema = 0;

  const isLiveUpdate = index === candles.length - 1;
  const isCompletedUpdate = index === candles.length - 2;
  const stableKey = (symbol && !isBacktestKey) ? `${symbol}:${interval}:${period}` : null;
  const stable = (stableKey && (isLiveUpdate || isCompletedUpdate))
    ? ctx.caches.emaStableCache.get(stableKey)
    : null;

  if (isLiveUpdate && stable && stable.time === candles[index - 1].time && stable.count === index) {
    prevEma = stable.value;
    ema = prevEma + multiplier * (targetCandle.close - prevEma);
    if (Number.isNaN(prevEma)) return null;
    return { values: [prevEma, ema], insufficientData };
  } else if (isCompletedUpdate && stable && stable.time === targetCandle.time && stable.count === len) {
    const stablePrev = calculateEMAAt(ctx, candles, index - 1, period, interval, symbol);
    prevEma = stablePrev.value;
    ema = stable.value;
  } else {
    ema = calculateSMA(ctx, candles, 0, period);
    for (let i = period; i < len; i++) {
      prevEma = ema;
      ema += multiplier * (candles[i].close - ema);
    }

    if (stableKey && index === candles.length - 2) {
      ctx.caches.emaStableCache.set(stableKey, {
        time: targetCandle.time,
        value: ema,
        count: len,
      });
      if (ctx.caches.emaStableCache.size > 1000) {
        const iter = ctx.caches.emaStableCache.keys();
        for (let i = 0; i < 100; i++) {
          const next = iter.next();
          if (next.done) break;
          ctx.caches.emaStableCache.delete(next.value);
        }
      }
    }
  }

  if (Number.isNaN(prevEma)) return null;
  const result: { values: [number, number]; insufficientData: boolean } = { values: [prevEma, ema], insufficientData };
  if (cacheKey && !isLiveUpdate) {
    if (ctx.caches.emaDualCache.size >= 1000 && !ctx.caches.emaDualCache.has(cacheKey)) {
      const iter = ctx.caches.emaDualCache.keys();
      for (let i = 0; i < 100; i++) {
        const next = iter.next();
        if (next.done) break;
        ctx.caches.emaDualCache.delete(next.value);
      }
    }
    ctx.caches.emaDualCache.set(cacheKey, result);
  }
  return result;
}

export function calculateMACDLast(
  ctx: SignalEngineContext,
  candles: Candle[],
  fastPeriod: number,
  slowPeriod: number,
  signalPeriod: number,
  symbol?: string,
  interval?: string,
  offsetFromEnd: number = 0,
): { macdLine: number; signalLine: number; histogram: number; insufficientData: boolean } {
  const len = candles.length;
  const minNeeded = Math.max(fastPeriod, slowPeriod) + signalPeriod;
  // BOLT: Zero-copy O(1) live-tail fast path when stable prefix is cached (avoids 3x full array .slice() per tick)
  if (
    offsetFromEnd === 0 &&
    slowPeriod >= fastPeriod &&
    signalPeriod >= 1 &&
    len >= minNeeded
  ) {
    const firstCandle = candles[0];
    const midCandle = candles[Math.floor(len / 2)];
    const prevCandle = candles[len - 2];
    const lastCandle = candles[len - 1];
    const stablePrefixKey = symbol && interval
      ? `${symbol}:${interval}:${fastPeriod}:${slowPeriod}:${signalPeriod}:${len}:${firstCandle.time}:${midCandle.time}:${prevCandle.time}:${prevCandle.close}`
      : `anon:${fastPeriod}:${slowPeriod}:${signalPeriod}:${len}:${firstCandle.time}:${midCandle.time}:${prevCandle.time}:${prevCandle.close}`;
    const stable = ctx.caches.macdStableCache.get(stablePrefixKey);
    if (stable) {
      if (stable.insufficientData) {
        return { macdLine: 0, signalLine: 0, histogram: 0, insufficientData: true };
      }
      const fastMult = 2 / (fastPeriod + 1);
      const slowMult = 2 / (slowPeriod + 1);
      const signalMult = 2 / (signalPeriod + 1);
      const lastClose = lastCandle.close;
      const fastEma = stable.prevFastEma + fastMult * (lastClose - stable.prevFastEma);
      const slowEma = stable.prevSlowEma + slowMult * (lastClose - stable.prevSlowEma);
      const macdVal = fastEma - slowEma;
      const signalEma = stable.prevSignalEma + signalMult * (macdVal - stable.prevSignalEma);
      return {
        macdLine: macdVal,
        signalLine: signalEma,
        histogram: macdVal - signalEma,
        insufficientData: false,
      };
    }
  }

  const res = calculateMACD(ctx, candles, fastPeriod, slowPeriod, signalPeriod, symbol, interval);
  if (res.insufficientData || !res.histogram || res.histogram.length <= offsetFromEnd) {
    return { macdLine: 0, signalLine: 0, histogram: 0, insufficientData: true };
  }
  const idx = res.histogram.length - 1 - offsetFromEnd;
  return {
    macdLine: res.macdLine[idx],
    signalLine: res.signalLine[idx],
    histogram: res.histogram[idx],
    insufficientData: false,
  };
}

export function calculateMACD(
  ctx: SignalEngineContext,
  candles: Candle[],
  fastPeriod: number,
  slowPeriod: number,
  signalPeriod: number,
  symbol?: string,
  interval?: string,
): { macdLine: number[]; signalLine: number[]; histogram: number[]; insufficientData: boolean } {
  const len = candles.length;
  const minNeeded = Math.max(fastPeriod, slowPeriod) + signalPeriod;
  const insufficientData = len < minNeeded * 2;

  if (len < minNeeded) {
    const macdLine = new Array<number>(len).fill(0);
    const signalLine = new Array<number>(len).fill(0);
    const histogram = new Array<number>(len).fill(0);
    return { macdLine, signalLine, histogram, insufficientData: true };
  }

  const firstCandle = candles[0];
  const midCandle = candles[Math.floor(len / 2)];
  const prevCandle = candles[len - 2];
  const lastCandle = candles[len - 1];
  const canUseStablePrefix = slowPeriod >= fastPeriod && signalPeriod >= 1 && len >= minNeeded;
  const stablePrefixKey = canUseStablePrefix
    ? (symbol && interval
        ? `${symbol}:${interval}:${fastPeriod}:${slowPeriod}:${signalPeriod}:${len}:${firstCandle.time}:${midCandle.time}:${prevCandle.time}:${prevCandle.close}`
        : `anon:${fastPeriod}:${slowPeriod}:${signalPeriod}:${len}:${firstCandle.time}:${midCandle.time}:${prevCandle.time}:${prevCandle.close}`)
    : null;

  if (stablePrefixKey) {
    const stable = ctx.caches.macdStableCache.get(stablePrefixKey);
    if (stable) {
      if (stable.lastClose === lastCandle.close) {
        return stable.lastResult;
      }
      const fastMult = 2 / (fastPeriod + 1);
      const slowMult = 2 / (slowPeriod + 1);
      const signalMult = 2 / (signalPeriod + 1);
      const lastClose = lastCandle.close;
      const fastEma = stable.prevFastEma + fastMult * (lastClose - stable.prevFastEma);
      const slowEma = stable.prevSlowEma + slowMult * (lastClose - stable.prevSlowEma);
      const macdVal = fastEma - slowEma;
      const signalEma = stable.prevSignalEma + signalMult * (macdVal - stable.prevSignalEma);

      const macdLine = stable.baseMacdLine.slice();
      const signalLine = stable.baseSignalLine.slice();
      const histogram = stable.baseHistogram.slice();
      macdLine[len - 1] = macdVal;
      signalLine[len - 1] = signalEma;
      histogram[len - 1] = macdVal - signalEma;

      const nextResult = { macdLine, signalLine, histogram, insufficientData: stable.insufficientData };
      stable.lastClose = lastClose;
      stable.lastResult = nextResult;
      return nextResult;
    }
  }

  const cacheKey = !stablePrefixKey
    ? (symbol && interval
        ? `${symbol}:${interval}:${fastPeriod}:${slowPeriod}:${signalPeriod}:${len}:${firstCandle.time}:${midCandle.time}:${lastCandle.time}:${lastCandle.close}`
        : `anon:${fastPeriod}:${slowPeriod}:${signalPeriod}:${len}:${firstCandle.time}:${midCandle.time}:${lastCandle.time}:${lastCandle.close}`)
    : null;

  if (cacheKey) {
    const cached = ctx.caches.macdCache.get(cacheKey);
    if (cached) return cached;
  }

  const macdLine = new Array<number>(len);
  const signalLine = new Array<number>(len);
  const histogram = new Array<number>(len);

  const fastMult = 2 / (fastPeriod + 1);
  const slowMult = 2 / (slowPeriod + 1);
  const signalMult = 2 / (signalPeriod + 1);

  let fastEma = 0;
  let slowEma = 0;
  let prevFastEma = 0;
  let prevSlowEma = 0;

  let fastSum = 0;
  for (let i = 0; i < fastPeriod; i++) fastSum += candles[i].close;
  fastEma = fastSum / fastPeriod;

  let slowSum = 0;
  for (let i = 0; i < slowPeriod; i++) slowSum += candles[i].close;
  slowEma = slowSum / slowPeriod;

  if (slowPeriod >= fastPeriod) {
    const limit1 = fastPeriod - 1;
    for (let i = 0; i < limit1; i++) {
      macdLine[i] = 0;
    }

    fastEma = fastSum / fastPeriod;
    macdLine[limit1] = fastEma;

    const limit2 = slowPeriod - 1;
    for (let i = fastPeriod; i < limit2; i++) {
      fastEma += fastMult * (candles[i].close - fastEma);
      macdLine[i] = fastEma;
    }

    if (limit2 >= fastPeriod) {
      fastEma += fastMult * (candles[limit2].close - fastEma);
    }
    slowEma = slowSum / slowPeriod;
    macdLine[limit2] = fastEma - slowEma;

    const completedEnd = len - 1;
    for (let i = slowPeriod; i < completedEnd; i++) {
      fastEma += fastMult * (candles[i].close - fastEma);
      slowEma += slowMult * (candles[i].close - slowEma);
      macdLine[i] = fastEma - slowEma;
    }
    prevFastEma = fastEma;
    prevSlowEma = slowEma;

    if (completedEnd >= slowPeriod) {
      fastEma += fastMult * (candles[completedEnd].close - fastEma);
      slowEma += slowMult * (candles[completedEnd].close - slowEma);
      macdLine[completedEnd] = fastEma - slowEma;
    }
  } else {
    for (let i = 0; i < len; i++) {
      if (i >= fastPeriod) {
        fastEma += fastMult * (candles[i].close - fastEma);
      } else if (i === fastPeriod - 1) {
        fastEma = fastSum / fastPeriod;
      }

      if (i >= slowPeriod) {
        slowEma += slowMult * (candles[i].close - slowEma);
      } else if (i === slowPeriod - 1) {
        slowEma = slowSum / slowPeriod;
      }

      macdLine[i] = fastEma - slowEma;
    }
  }

  const startIdx = slowPeriod - 1;
  let signalSum = 0;
  for (let i = startIdx; i < startIdx + signalPeriod; i++) {
    signalSum += macdLine[i];
  }
  let signalEma = signalSum / signalPeriod;

  const limit = startIdx + signalPeriod - 1;

  for (let i = 0; i < limit; i++) {
    signalLine[i] = 0;
    histogram[i] = 0;
  }

  signalLine[limit] = signalEma;
  histogram[limit] = macdLine[limit] - signalEma;

  const completedEnd = len - 1;
  for (let i = limit + 1; i < completedEnd; i++) {
    signalEma += signalMult * (macdLine[i] - signalEma);
    signalLine[i] = signalEma;
    histogram[i] = macdLine[i] - signalEma;
  }
  const prevSignalEma = signalEma;

  if (completedEnd >= limit + 1) {
    signalEma += signalMult * (macdLine[completedEnd] - signalEma);
    signalLine[completedEnd] = signalEma;
    histogram[completedEnd] = macdLine[completedEnd] - signalEma;
  }

  const result = { macdLine, signalLine, histogram, insufficientData };

  if (stablePrefixKey) {
    if (ctx.caches.macdStableCache.size >= 500) {
      const iter = ctx.caches.macdStableCache.keys();
      for (let i = 0; i < 50; i++) {
        const next = iter.next();
        if (next.done) break;
        ctx.caches.macdStableCache.delete(next.value);
      }
    }
    ctx.caches.macdStableCache.set(stablePrefixKey, {
      prevFastEma,
      prevSlowEma,
      prevSignalEma,
      baseMacdLine: macdLine,
      baseSignalLine: signalLine,
      baseHistogram: histogram,
      insufficientData,
      lastClose: lastCandle.close,
      lastResult: result,
    });
  } else if (cacheKey) {
    if (ctx.caches.macdCache.size >= 1000) {
      const iter = ctx.caches.macdCache.keys();
      for (let i = 0; i < 100; i++) {
        const next = iter.next();
        if (next.done) break;
        ctx.caches.macdCache.delete(next.value);
      }
    }
    ctx.caches.macdCache.set(cacheKey, result);
  }

  return result;
}

export function calculateSupertrend(
  ctx: SignalEngineContext,
  candles: Candle[],
  period: number,
  multiplier: number,
  symbol?: string,
  interval?: string,
): { supertrend: number[]; direction: ('up' | 'down')[]; insufficientData: boolean } {
  const len = candles.length;
  const insufficientData = len < period * 3;

  if (len < period + 1) {
    return {
      supertrend: new Array<number>(len).fill(0),
      direction: new Array<'up' | 'down'>(len).fill('up'),
      insufficientData: true,
    };
  }

  const firstCandle = candles[0];
  const midCandle = candles[Math.floor(len / 2)];
  const prevCandle = candles[len - 2];
  const lastCandle = candles[len - 1];
  const stablePrefixKey = symbol && interval
    ? `${symbol}:${interval}:${period}:${multiplier}:${len}:${firstCandle.time}:${midCandle.time}:${prevCandle.time}:${prevCandle.close}:${prevCandle.high}:${prevCandle.low}`
    : `anon:${period}:${multiplier}:${len}:${firstCandle.time}:${midCandle.time}:${prevCandle.time}:${prevCandle.close}:${prevCandle.high}:${prevCandle.low}`;

  const stable = ctx.caches.supertrendCache.get(stablePrefixKey);
  if (stable) {
    if (
      stable.lastClose === lastCandle.close &&
      stable.lastHigh === lastCandle.high &&
      stable.lastLow === lastCandle.low
    ) {
      return stable.lastResult;
    }

    const prevClose = prevCandle.close;
    const hL = lastCandle.high - lastCandle.low;
    const hC = Math.abs(lastCandle.high - prevClose);
    const lC = Math.abs(lastCandle.low - prevClose);
    const tr = Math.max(hL, hC, lC);
    const atr = (stable.prevAtr * (period - 1) + tr) / period;
    const hl2 = (lastCandle.high + lastCandle.low) / 2;
    const basicUpper = hl2 + multiplier * atr;
    const basicLower = hl2 - multiplier * atr;

    const finalUpper = (basicUpper < stable.prevFinalUpper || prevClose > stable.prevFinalUpper)
      ? basicUpper
      : stable.prevFinalUpper;
    const finalLower = (basicLower > stable.prevFinalLower || prevClose < stable.prevFinalLower)
      ? basicLower
      : stable.prevFinalLower;

    let lastST: number;
    let lastDir: 'up' | 'down';
    if (stable.prevST === stable.prevFinalUpper) {
      if (lastCandle.close > finalUpper) {
        lastST = finalLower;
        lastDir = 'up';
      } else {
        lastST = finalUpper;
        lastDir = 'down';
      }
    } else {
      if (lastCandle.close < finalLower) {
        lastST = finalUpper;
        lastDir = 'down';
      } else {
        lastST = finalLower;
        lastDir = 'up';
      }
    }

    const supertrend = stable.baseSupertrend.slice();
    const direction = stable.baseDirection.slice();
    supertrend[len - 1] = lastST;
    direction[len - 1] = lastDir;
    const nextResult = { supertrend, direction, insufficientData: stable.insufficientData };
    stable.lastClose = lastCandle.close;
    stable.lastHigh = lastCandle.high;
    stable.lastLow = lastCandle.low;
    stable.lastResult = nextResult;
    return nextResult;
  }

  const supertrend = new Array<number>(len).fill(0);
  const direction = new Array<'up' | 'down'>(len).fill('up');

  let trSum = candles[0].high - candles[0].low;
  for (let i = 1; i < period; i++) {
    const hL = candles[i].high - candles[i].low;
    const hC = Math.abs(candles[i].high - candles[i - 1].close);
    const lC = Math.abs(candles[i].low - candles[i - 1].close);
    trSum += Math.max(hL, hC, lC);
  }

  let prevAtr = trSum / period;

  const initHl2 = (candles[period - 1].high + candles[period - 1].low) / 2;
  let prevFinalUpper = initHl2 + multiplier * prevAtr;
  let prevFinalLower = initHl2 - multiplier * prevAtr;

  supertrend[period - 1] = prevFinalUpper;
  direction[period - 1] = 'down';

  let savedPrevAtr = prevAtr;
  let savedPrevFinalUpper = prevFinalUpper;
  let savedPrevFinalLower = prevFinalLower;
  let savedPrevST = supertrend[period - 1];

  const lastIdx = len - 1;
  for (let i = period; i < len; i++) {
    if (i === lastIdx) {
      savedPrevAtr = prevAtr;
      savedPrevFinalUpper = prevFinalUpper;
      savedPrevFinalLower = prevFinalLower;
      savedPrevST = supertrend[i - 1];
    }

    const hL = candles[i].high - candles[i].low;
    const hC = Math.abs(candles[i].high - candles[i - 1].close);
    const lC = Math.abs(candles[i].low - candles[i - 1].close);
    const tr = Math.max(hL, hC, lC);

    const atr = (prevAtr * (period - 1) + tr) / period;
    prevAtr = atr;

    const hl2 = (candles[i].high + candles[i].low) / 2;
    const basicUpper = hl2 + multiplier * atr;
    const basicLower = hl2 - multiplier * atr;

    const prevClose = candles[i - 1].close;
    const finalUpper = (basicUpper < prevFinalUpper || prevClose > prevFinalUpper)
      ? basicUpper
      : prevFinalUpper;
    const finalLower = (basicLower > prevFinalLower || prevClose < prevFinalLower)
      ? basicLower
      : prevFinalLower;

    const prevST = supertrend[i - 1];
    if (prevST === prevFinalUpper) {
      if (candles[i].close > finalUpper) {
        supertrend[i] = finalLower;
        direction[i] = 'up';
      } else {
        supertrend[i] = finalUpper;
        direction[i] = 'down';
      }
    } else {
      if (candles[i].close < finalLower) {
        supertrend[i] = finalUpper;
        direction[i] = 'down';
      } else {
        supertrend[i] = finalLower;
        direction[i] = 'up';
      }
    }

    prevFinalUpper = finalUpper;
    prevFinalLower = finalLower;
  }

  const result = { supertrend, direction, insufficientData };

  if (ctx.caches.supertrendCache.size >= 1000) {
    const iter = ctx.caches.supertrendCache.keys();
    for (let i = 0; i < 100; i++) {
      const next = iter.next();
      if (next.done) break;
      ctx.caches.supertrendCache.delete(next.value);
    }
  }
  ctx.caches.supertrendCache.set(stablePrefixKey, {
    prevAtr: savedPrevAtr,
    prevFinalUpper: savedPrevFinalUpper,
    prevFinalLower: savedPrevFinalLower,
    prevST: savedPrevST,
    baseSupertrend: supertrend,
    baseDirection: direction,
    insufficientData,
    lastClose: lastCandle.close,
    lastHigh: lastCandle.high,
    lastLow: lastCandle.low,
    lastResult: result,
  });

  return result;
}

export function findLatestEmaDualCrossCached(
  ctx: SignalEngineContext,
  symbol: string,
  interval: string,
  candles: Candle[],
  fastPeriod: number,
  slowPeriod: number,
  side: 'LONG' | 'SHORT',
  useClosedOnly: boolean,
): ReturnType<typeof findLatestEmaDualCross> {
  if (!candles || candles.length === 0) {
    return { aligned: false, crossFound: false, exactCrossFound: false, crossIndex: -1 };
  }
  const len = candles.length;
  const firstTime = candles[0]?.time || 0;
  const evalIdx = useClosedOnly ? len - 2 : len - 1;
  const evalCandle = evalIdx >= 0 ? candles[evalIdx] : undefined;
  const tailSig = useClosedOnly
    ? `${evalCandle?.time || 0}`
    : `${evalCandle?.time || 0}:${evalCandle?.close || 0}`;
  const cacheKey = `${symbol}:${interval}:${fastPeriod}:${slowPeriod}:${side}:${useClosedOnly ? 1 : 0}:${len}:${firstTime}:${tailSig}`;

  const cached = ctx.caches.emaCrossAnchorCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const result = findLatestEmaDualCross(candles, fastPeriod, slowPeriod, side, useClosedOnly);
  if (ctx.caches.emaCrossAnchorCache.size >= SignalEngineCaches.EMA_CROSS_ANCHOR_CACHE_MAX) {
    const oldestKey = ctx.caches.emaCrossAnchorCache.keys().next().value;
    if (oldestKey !== undefined) ctx.caches.emaCrossAnchorCache.delete(oldestKey);
  }
  ctx.caches.emaCrossAnchorCache.set(cacheKey, result);
  return result;
}

export function getCachedEfficiencyRatio(
  ctx: SignalEngineContext,
  symbol: string,
  interval: string,
  candles: Candle[],
  opts: { period: number; minThreshold: number; directional: boolean; mode: EfficiencyRatioMode },
  isBacktest: boolean,
): EfficiencyRatioResult {
  const len = candles.length;
  const tipIdx = opts.mode === 'live' ? len - 1 : Math.max(0, len - 2);
  const tip = len > 0 ? candles[tipIdx] : undefined;
  const tipTs = tip ? ((tip as any).openTime ?? tip.time ?? 0) : 0;
  const tipClose = tip ? tip.close : 0;
  const cacheKey = `${isBacktest ? '__bt__:' : ''}${symbol}:${interval}:${len}:${tipTs}:${tipClose}:${opts.period}:${opts.minThreshold}:${opts.directional ? 1 : 0}:${opts.mode}`;
  const cached = ctx.caches.erCache.get(cacheKey);
  if (cached) return cached;
  const computed = computeEfficiencyRatio(candles, opts);
  ctx.caches.erCache.set(cacheKey, computed);
  return computed;
}

export function getCachedNoiseBand(
  ctx: SignalEngineContext,
  symbol: string,
  interval: string,
  candles: Candle[],
  opts: {
    anchor: NoiseBandAnchor;
    lookback: number;
    multiplier: number;
    volMethod: NoiseBandVolMethod;
    mode: NoiseBandMode;
    maxExpansionPct: number;
    purpose: 'entry' | 'exit';
    positionSide?: 'LONG' | 'SHORT';
  },
  isBacktest: boolean,
): NoiseBandResult {
  const len = candles.length;
  const last = len > 0 ? candles[len - 1] : undefined;
  const prev = len > 1 ? candles[len - 2] : undefined;
  const lastTs = last ? ((last as any).openTime ?? last.time ?? 0) : 0;
  const prevTs = prev ? ((prev as any).openTime ?? prev.time ?? 0) : 0;
  const priceKey = opts.mode === 'close_break' ? (prev?.close ?? 0) : (last?.close ?? 0);
  const cacheKey = `${isBacktest ? '__bt__:' : ''}${symbol}:${interval}:${len}:${prevTs}:${lastTs}:${priceKey}:${opts.anchor}:${opts.lookback}:${opts.multiplier}:${opts.volMethod}:${opts.mode}:${opts.maxExpansionPct}:${opts.purpose}:${opts.positionSide ?? 'ANY'}`;
  const cached = ctx.caches.noiseBandCache.get(cacheKey);
  if (cached) return cached;
  const computed = computeNoiseBand(candles, opts);
  ctx.caches.noiseBandCache.set(cacheKey, computed);
  return computed;
}

export function getCachedRegimeResult<T>(
  ctx: SignalEngineContext,
  kind: string,
  symbol: string,
  interval: string,
  candles: Candle[],
  paramTag: string,
  mode: 'completed' | 'live',
  isBacktest: boolean,
  computeFn: () => T,
): T {
  const len = candles.length;
  const tipIdx = mode === 'live' ? len - 1 : Math.max(0, len - 2);
  const tip = len > 0 ? candles[tipIdx] : undefined;
  const tipTs = tip ? ((tip as any).openTime ?? tip.time ?? 0) : 0;
  const tipClose = tip ? tip.close : 0;
  const cacheKey = `${isBacktest ? '__bt__:' : ''}${symbol}:${interval}:${kind}:${len}:${tipTs}:${tipClose}:${paramTag}`;
  const cached = ctx.caches.regimeIndicatorCache.get(cacheKey);
  if (cached !== undefined) return cached as T;
  const computed = computeFn();
  ctx.caches.regimeIndicatorCache.set(cacheKey, computed);
  return computed;
}
