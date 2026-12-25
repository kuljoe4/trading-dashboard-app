/**
 * Zero-allocation O(N) Anti-Chop Regime Suite, Stateful 5m Momentum Pullback
 * Continuation, ATR-Based Swing Stop Loss, ER Hysteresis, and MFE Time Stop
 * utilities.
 *
 * Shared across the NestJS trading engine, preview scanner server, and
 * lightweight backtester to guarantee identical mathematical behavior.
 */

import type { EfficiencyNoiseCandle, EfficiencyRatioResult } from './efficiency-noise.util';

export type EvalMode = 'completed' | 'live';

function clamp(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return val < min ? min : val > max ? max : val;
}

function resolveEndIndex(candles: readonly EfficiencyNoiseCandle[], mode: EvalMode = 'completed', endIdxOverride?: number): number {
  const len = candles.length;
  if (len === 0) return -1;
  if (endIdxOverride !== undefined && Number.isFinite(endIdxOverride)) {
    const idx = Math.min(len - 1, Math.max(-1, Math.floor(endIdxOverride)));
    return idx;
  }
  if (mode === 'live') return len - 1;
  const last = candles[len - 1];
  if (last && (last.isFinal === true || last.isClosed === true)) {
    return len - 1;
  }
  if (last && (last.isFinal === false || last.isClosed === false)) {
    return len - 2;
  }
  return len >= 2 ? len - 2 : len - 1;
}

// ============================================================================
// 1. ER Regime Hysteresis
// ============================================================================

export interface ErHysteresisOptions {
  enableThreshold?: number;
  disableThreshold?: number;
}

export type ErHysteresisState = 'ENABLED' | 'HOLD_ON' | 'HOLD_OFF' | 'DISABLED' | 'INSUFFICIENT';

export interface ErHysteresisResult {
  enabled: boolean;
  state: ErHysteresisState;
  er: number;
  enableThreshold: number;
  disableThreshold: number;
}

export function evaluateErHysteresis(
  erResult: Pick<EfficiencyRatioResult, 'sufficientData' | 'er' | 'threshold'>,
  prevEnabled: boolean | undefined,
  options: ErHysteresisOptions = {},
): ErHysteresisResult {
  const enableThreshold = clamp(Number(options.enableThreshold ?? erResult.threshold ?? 0.35), 0.05, 0.95);
  const rawDisable = options.disableThreshold !== undefined && Number.isFinite(Number(options.disableThreshold))
    ? Number(options.disableThreshold)
    : Math.max(0.05, Number((enableThreshold - 0.1).toFixed(2)));
  const disableThreshold = clamp(rawDisable, 0.01, Math.max(0.01, enableThreshold - 0.01));

  if (!erResult.sufficientData) {
    return {
      enabled: prevEnabled ?? false,
      state: 'INSUFFICIENT',
      er: erResult.er,
      enableThreshold: Number(enableThreshold.toFixed(4)),
      disableThreshold: Number(disableThreshold.toFixed(4)),
    };
  }

  if (erResult.er >= enableThreshold) {
    return {
      enabled: true,
      state: 'ENABLED',
      er: erResult.er,
      enableThreshold: Number(enableThreshold.toFixed(4)),
      disableThreshold: Number(disableThreshold.toFixed(4)),
    };
  }

  if (erResult.er <= disableThreshold) {
    return {
      enabled: false,
      state: 'DISABLED',
      er: erResult.er,
      enableThreshold: Number(enableThreshold.toFixed(4)),
      disableThreshold: Number(disableThreshold.toFixed(4)),
    };
  }

  // Inside hysteresis deadband (disableThreshold, enableThreshold): retain previous regime
  const retained = prevEnabled === true;
  return {
    enabled: retained,
    state: retained ? 'HOLD_ON' : 'HOLD_OFF',
    er: erResult.er,
    enableThreshold: Number(enableThreshold.toFixed(4)),
    disableThreshold: Number(disableThreshold.toFixed(4)),
  };
}

// ============================================================================
// 2. Wilder ATR helper (scalar O(N))
// ============================================================================

export function computeWilderAtrAt(
  candles: readonly EfficiencyNoiseCandle[],
  period = 14,
  endIdx?: number,
): { sufficientData: boolean; atr: number } {
  const p = Math.round(clamp(Number(period || 14), 2, 100));
  const lastIdx = endIdx !== undefined ? Math.min(endIdx, candles.length - 1) : resolveEndIndex(candles, 'completed');
  if (lastIdx < p) {
    return { sufficientData: false, atr: 0 };
  }

  let trSum = 0;
  for (let i = 1; i <= p; i++) {
    const cur = candles[i];
    const prev = candles[i - 1];
    const h = Number(cur.high);
    const l = Number(cur.low);
    const pc = Number(prev.close);
    if (!Number.isFinite(h) || !Number.isFinite(l) || !Number.isFinite(pc)) continue;
    trSum += Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
  }
  let atr = trSum / p;
  for (let i = p + 1; i <= lastIdx; i++) {
    const cur = candles[i];
    const prev = candles[i - 1];
    const h = Number(cur.high);
    const l = Number(cur.low);
    const pc = Number(prev.close);
    if (!Number.isFinite(h) || !Number.isFinite(l) || !Number.isFinite(pc)) continue;
    const tr = Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
    atr = ((atr * (p - 1)) + tr) / p;
  }

  return { sufficientData: Number.isFinite(atr) && atr > 0, atr: Number.isFinite(atr) ? atr : 0 };
}

// ============================================================================
// 3. ADX (14) Trend Strength
// ============================================================================

export interface AdxOptions {
  period?: number;
  minThreshold?: number;
  directional?: boolean;
  mode?: EvalMode;
  endIdx?: number;
}

export interface AdxResult {
  sufficientData: boolean;
  adx: number;
  plusDi: number;
  minusDi: number;
  threshold: number;
  period: number;
  directional: boolean;
  direction: 'LONG' | 'SHORT' | 'NEUTRAL';
  regime: 'STRONG_TREND' | 'TREND' | 'WEAK';
  fired: boolean;
  side: 'LONG' | 'SHORT' | null;
}

export function computeADX(
  candles: readonly EfficiencyNoiseCandle[],
  options: AdxOptions = {},
): AdxResult {
  const period = Math.round(clamp(Number(options.period ?? 14), 2, 100));
  const threshold = clamp(Number(options.minThreshold ?? 23), 5, 80);
  const directional = Boolean(options.directional ?? false);
  const mode: EvalMode = options.mode === 'live' ? 'live' : 'completed';
  const endIdx = resolveEndIndex(candles, mode, options.endIdx);

  if (endIdx < period * 2) {
    return {
      sufficientData: false,
      adx: 0,
      plusDi: 0,
      minusDi: 0,
      threshold,
      period,
      directional,
      direction: 'NEUTRAL',
      regime: 'WEAK',
      fired: false,
      side: null,
    };
  }

  let trSmooth = 0;
  let plusDmSmooth = 0;
  let minusDmSmooth = 0;

  for (let i = 1; i <= period; i++) {
    const cur = candles[i];
    const prev = candles[i - 1];
    const h = Number(cur.high);
    const l = Number(cur.low);
    const ph = Number(prev.high);
    const pl = Number(prev.low);
    const pc = Number(prev.close);
    const tr = Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
    const upMove = h - ph;
    const downMove = pl - l;
    const plusDm = upMove > downMove && upMove > 0 ? upMove : 0;
    const minusDm = downMove > upMove && downMove > 0 ? downMove : 0;
    trSmooth += tr;
    plusDmSmooth += plusDm;
    minusDmSmooth += minusDm;
  }

  let dxSum = 0;
  let dxCount = 0;
  let adx = 0;
  let plusDi = 0;
  let minusDi = 0;

  const calcDiAndDx = () => {
    plusDi = trSmooth > 1e-12 ? (plusDmSmooth / trSmooth) * 100 : 0;
    minusDi = trSmooth > 1e-12 ? (minusDmSmooth / trSmooth) * 100 : 0;
    const diSum = plusDi + minusDi;
    return diSum > 1e-12 ? (Math.abs(plusDi - minusDi) / diSum) * 100 : 0;
  };

  dxSum += calcDiAndDx();
  dxCount = 1;

  for (let i = period + 1; i <= endIdx; i++) {
    const cur = candles[i];
    const prev = candles[i - 1];
    const h = Number(cur.high);
    const l = Number(cur.low);
    const ph = Number(prev.high);
    const pl = Number(prev.low);
    const pc = Number(prev.close);
    const tr = Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
    const upMove = h - ph;
    const downMove = pl - l;
    const plusDm = upMove > downMove && upMove > 0 ? upMove : 0;
    const minusDm = downMove > upMove && downMove > 0 ? downMove : 0;

    trSmooth = trSmooth - trSmooth / period + tr;
    plusDmSmooth = plusDmSmooth - plusDmSmooth / period + plusDm;
    minusDmSmooth = minusDmSmooth - minusDmSmooth / period + minusDm;

    const dx = calcDiAndDx();
    if (dxCount < period) {
      dxSum += dx;
      dxCount++;
      if (dxCount === period) {
        adx = dxSum / period;
      }
    } else {
      adx = ((adx * (period - 1)) + dx) / period;
    }
  }

  const clampedAdx = clamp(adx, 0, 100);
  const clampedPlus = clamp(plusDi, 0, 100);
  const clampedMinus = clamp(minusDi, 0, 100);
  const direction: 'LONG' | 'SHORT' | 'NEUTRAL' =
    clampedPlus > clampedMinus + 0.5 ? 'LONG' : clampedMinus > clampedPlus + 0.5 ? 'SHORT' : 'NEUTRAL';

  const fired = clampedAdx >= threshold && (!directional || direction !== 'NEUTRAL');
  const side: 'LONG' | 'SHORT' | null = fired && directional && direction !== 'NEUTRAL' ? direction : null;
  const regime: AdxResult['regime'] =
    clampedAdx >= Math.max(threshold + 12, 35) ? 'STRONG_TREND' : clampedAdx >= threshold ? 'TREND' : 'WEAK';

  return {
    sufficientData: true,
    adx: Number(clampedAdx.toFixed(2)),
    plusDi: Number(clampedPlus.toFixed(2)),
    minusDi: Number(clampedMinus.toFixed(2)),
    threshold: Number(threshold.toFixed(2)),
    period,
    directional,
    direction,
    regime,
    fired,
    side,
  };
}

// ============================================================================
// 4. Choppiness Index (14) Anti-Chop
// ============================================================================

export interface ChoppinessOptions {
  period?: number;
  maxThreshold?: number;
  mode?: EvalMode;
  endIdx?: number;
}

export interface ChoppinessResult {
  sufficientData: boolean;
  chop: number; // 0..100 (lower = trendier, higher = choppier)
  threshold: number;
  period: number;
  regime: 'TRENDING' | 'TRANSITION' | 'CHOPPY';
  fired: boolean;
  side: null;
}

export function computeChoppinessIndex(
  candles: readonly EfficiencyNoiseCandle[],
  options: ChoppinessOptions = {},
): ChoppinessResult {
  const period = Math.round(clamp(Number(options.period ?? 14), 2, 100));
  const threshold = clamp(Number(options.maxThreshold ?? 45), 10, 90);
  const mode: EvalMode = options.mode === 'live' ? 'live' : 'completed';
  const endIdx = resolveEndIndex(candles, mode, options.endIdx);
  const startIdx = endIdx - period + 1;

  if (endIdx < period || startIdx < 1) {
    return {
      sufficientData: false,
      chop: 50,
      threshold,
      period,
      regime: 'TRANSITION',
      fired: false,
      side: null,
    };
  }

  let sumTr = 0;
  let maxHigh = -Infinity;
  let minLow = Infinity;

  for (let i = startIdx; i <= endIdx; i++) {
    const cur = candles[i];
    const prev = candles[i - 1];
    const h = Number(cur.high);
    const l = Number(cur.low);
    const pc = Number(prev.close);
    if (!Number.isFinite(h) || !Number.isFinite(l) || !Number.isFinite(pc)) continue;
    if (h > maxHigh) maxHigh = h;
    if (l < minLow) minLow = l;
    sumTr += Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
  }

  const range = maxHigh - minLow;
  const rawChop = range > 1e-12 && sumTr > 0
    ? (100 * Math.log10(sumTr / range)) / Math.log10(period)
    : 100;
  const chop = clamp(rawChop, 0, 100);
  const fired = chop <= threshold;
  const regime: ChoppinessResult['regime'] =
    chop <= Math.min(threshold, 38.2) ? 'TRENDING' : chop >= 61.8 ? 'CHOPPY' : 'TRANSITION';

  return {
    sufficientData: true,
    chop: Number(chop.toFixed(2)),
    threshold: Number(threshold.toFixed(2)),
    period,
    regime,
    fired,
    side: null,
  };
}

// ============================================================================
// 5. EMA Slope Alignment
// ============================================================================

export interface EmaSlopeOptions {
  period?: number;
  lookback?: number;
  minSlopePct?: number;
  mode?: EvalMode;
  endIdx?: number;
}

export interface EmaSlopeResult {
  sufficientData: boolean;
  ema: number;
  prevEma: number;
  slopePct: number;
  minSlopePct: number;
  period: number;
  lookback: number;
  direction: 'LONG' | 'SHORT' | 'FLAT';
  fired: boolean;
  side: 'LONG' | 'SHORT' | null;
}

export function computeEmaSlope(
  candles: readonly EfficiencyNoiseCandle[],
  options: EmaSlopeOptions = {},
): EmaSlopeResult {
  const period = Math.round(clamp(Number(options.period ?? 50), 2, 300));
  const lookback = Math.round(clamp(Number(options.lookback ?? 3), 1, 50));
  const minSlopePct = clamp(Number(options.minSlopePct ?? 0.05), 0, 10);
  const mode: EvalMode = options.mode === 'live' ? 'live' : 'completed';
  const endIdx = resolveEndIndex(candles, mode, options.endIdx);

  if (endIdx < period + lookback - 1) {
    return {
      sufficientData: false,
      ema: 0,
      prevEma: 0,
      slopePct: 0,
      minSlopePct,
      period,
      lookback,
      direction: 'FLAT',
      fired: false,
      side: null,
    };
  }

  let smaSum = 0;
  for (let i = 0; i < period; i++) {
    smaSum += Number(candles[i].close) || 0;
  }
  let ema = smaSum / period;
  const k = 2 / (period + 1);
  const prevTargetIdx = endIdx - lookback;
  let prevEma = prevTargetIdx === period - 1 ? ema : 0;

  for (let i = period; i <= endIdx; i++) {
    const close = Number(candles[i].close);
    if (Number.isFinite(close)) {
      ema = close * k + ema * (1 - k);
    }
    if (i === prevTargetIdx) {
      prevEma = ema;
    }
  }

  const slopePct = prevEma > 1e-12 ? ((ema - prevEma) / prevEma) * 100 : 0;
  const direction: EmaSlopeResult['direction'] =
    slopePct >= minSlopePct && slopePct > 0
      ? 'LONG'
      : slopePct <= -minSlopePct && slopePct < 0
        ? 'SHORT'
        : 'FLAT';

  return {
    sufficientData: true,
    ema,
    prevEma,
    slopePct: Number(slopePct.toFixed(4)),
    minSlopePct: Number(minSlopePct.toFixed(4)),
    period,
    lookback,
    direction,
    fired: direction !== 'FLAT',
    side: direction === 'FLAT' ? null : direction,
  };
}

// ============================================================================
// 6. ATR Percentile Volatility Regime
// ============================================================================

export interface AtrPercentileOptions {
  period?: number;
  lookback?: number;
  minPct?: number;
  maxPct?: number;
  mode?: EvalMode;
  endIdx?: number;
}

export interface AtrPercentileResult {
  sufficientData: boolean;
  atr: number;
  atrPctOfPrice: number;
  percentile: number; // 0..100
  minPct: number;
  maxPct: number;
  period: number;
  lookback: number;
  inBand: boolean;
  state: 'LOW_VOL' | 'OPTIMAL' | 'EXTREME_VOL' | 'INSUFFICIENT';
  fired: boolean;
  side: null;
}

export function computeAtrPercentile(
  candles: readonly EfficiencyNoiseCandle[],
  options: AtrPercentileOptions = {},
): AtrPercentileResult {
  const period = Math.round(clamp(Number(options.period ?? 14), 2, 100));
  const lookback = Math.round(clamp(Number(options.lookback ?? 100), 10, 500));
  const minPct = clamp(Number(options.minPct ?? 30), 0, 99);
  const maxPct = clamp(Number(options.maxPct ?? 90), minPct + 1, 100);
  const mode: EvalMode = options.mode === 'live' ? 'live' : 'completed';
  const endIdx = resolveEndIndex(candles, mode, options.endIdx);

  // Need at least period + min(20, lookback) bars to build meaningful percentile rank
  const minBars = period + Math.min(20, lookback);
  if (endIdx < minBars) {
    return {
      sufficientData: false,
      atr: 0,
      atrPctOfPrice: 0,
      percentile: 50,
      minPct,
      maxPct,
      period,
      lookback,
      inBand: false,
      state: 'INSUFFICIENT',
      fired: false,
      side: null,
    };
  }

  let trSum = 0;
  for (let i = 1; i <= period; i++) {
    const cur = candles[i];
    const prev = candles[i - 1];
    trSum += Math.max(
      Number(cur.high) - Number(cur.low),
      Math.abs(Number(cur.high) - Number(prev.close)),
      Math.abs(Number(cur.low) - Number(prev.close)),
    );
  }
  let atr = trSum / period;

  // Fixed-size Float64Array window (zero dynamic array resizing / GC pressure)
  const windowStart = Math.max(period, endIdx - lookback + 1);
  const windowLen = endIdx - windowStart + 1;
  const windowBuf = new Float64Array(windowLen);
  let writePos = 0;
  if (period >= windowStart) windowBuf[writePos++] = atr;

  for (let i = period + 1; i <= endIdx; i++) {
    const cur = candles[i];
    const prev = candles[i - 1];
    const tr = Math.max(
      Number(cur.high) - Number(cur.low),
      Math.abs(Number(cur.high) - Number(prev.close)),
      Math.abs(Number(cur.low) - Number(prev.close)),
    );
    atr = ((atr * (period - 1)) + tr) / period;
    if (i >= windowStart) {
      windowBuf[writePos++] = atr;
    }
  }

  let belowOrEqual = 0;
  for (let i = 0; i < writePos; i++) {
    if (windowBuf[i] <= atr) belowOrEqual++;
  }
  const percentile = writePos > 0 ? clamp((belowOrEqual / writePos) * 100, 0, 100) : 50;
  const evalClose = Number(candles[endIdx].close) || 1;
  const atrPctOfPrice = (atr / evalClose) * 100;
  const inBand = percentile >= minPct && percentile <= maxPct;
  const state: AtrPercentileResult['state'] =
    percentile < minPct ? 'LOW_VOL' : percentile > maxPct ? 'EXTREME_VOL' : 'OPTIMAL';

  return {
    sufficientData: true,
    atr,
    atrPctOfPrice: Number(atrPctOfPrice.toFixed(4)),
    percentile: Number(percentile.toFixed(1)),
    minPct,
    maxPct,
    period,
    lookback: writePos,
    inBand,
    state,
    fired: inBand,
    side: null,
  };
}

// ============================================================================
// 7. Relative Volume (RVOL) Confirmation
// ============================================================================

export interface RelativeVolumeOptions {
  period?: number;
  minMultiplier?: number;
  mode?: EvalMode;
  endIdx?: number;
}

export interface RelativeVolumeResult {
  sufficientData: boolean;
  rvol: number;
  currentVolume: number;
  avgVolume: number;
  threshold: number;
  period: number;
  state: 'SURGE' | 'CONFIRMED' | 'LOW' | 'INSUFFICIENT';
  fired: boolean;
  side: null;
}

export function computeRelativeVolume(
  candles: readonly EfficiencyNoiseCandle[],
  options: RelativeVolumeOptions = {},
): RelativeVolumeResult {
  const period = Math.round(clamp(Number(options.period ?? 20), 2, 200));
  const threshold = clamp(Number(options.minMultiplier ?? 1.3), 0.2, 10);
  const mode: EvalMode = options.mode === 'live' ? 'live' : 'completed';
  const endIdx = resolveEndIndex(candles, mode, options.endIdx);

  if (endIdx < period) {
    return {
      sufficientData: false,
      rvol: 0,
      currentVolume: 0,
      avgVolume: 0,
      threshold,
      period,
      state: 'INSUFFICIENT',
      fired: false,
      side: null,
    };
  }

  const currentVolume = Math.max(0, Number(candles[endIdx].volume ?? 0));
  let sumVol = 0;
  for (let i = endIdx - period; i < endIdx; i++) {
    sumVol += Math.max(0, Number(candles[i].volume ?? 0));
  }
  const avgVolume = sumVol / period;
  const rvol = avgVolume > 1e-12 ? currentVolume / avgVolume : 0;
  const fired = avgVolume > 1e-12 && rvol >= threshold;
  const state: RelativeVolumeResult['state'] =
    rvol >= threshold * 1.5 ? 'SURGE' : fired ? 'CONFIRMED' : 'LOW';

  return {
    sufficientData: true,
    rvol: Number(rvol.toFixed(2)),
    currentVolume,
    avgVolume,
    threshold: Number(threshold.toFixed(2)),
    period,
    state,
    fired,
    side: null,
  };
}

// ============================================================================
// 8. Stateful 5m Momentum Pullback Continuation Signal
// ============================================================================

export interface MomentumPullbackOptions {
  impulseLookback?: number;
  emaPeriod?: number;
  pullbackMinBars?: number;
  pullbackMaxBars?: number;
  requireVolContraction?: boolean;
  requireTriggerVolExpansion?: boolean;
  maxEmaAtrDist?: number; // 0 = disabled
  atrPeriod?: number;
  mode?: EvalMode;
  preferredSide?: 'LONG' | 'SHORT';
  endIdx?: number;
}

export interface MomentumPullbackResult {
  sufficientData: boolean;
  fired: boolean;
  side: 'LONG' | 'SHORT' | null;
  stage: 0 | 1 | 2 | 3; // 0=scanning, 1=impulse, 2=pullback, 3=continuation_trigger
  stageLabel: 'SCANNING' | 'IMPULSE' | 'PULLBACK' | 'TRIGGER_FIRED' | 'OVER_EXTENDED';
  impulsePassed: boolean;
  impulseBarAgo: number | null;
  impulseLevel: number;
  pullbackPassed: boolean;
  pullbackBars: number;
  pullbackMinBars: number;
  pullbackMaxBars: number;
  volContracted: boolean;
  triggerPassed: boolean;
  triggerVolExpanded: boolean;
  ema: number;
  atr: number;
  emaDistAtr: number;
  maxEmaAtrDist: number;
  overExtended: boolean;
  triggerLevel: number; // prior bar high (LONG) or low (SHORT)
  evalClose: number;
  swingLow: number;
  swingHigh: number;
  patternLow: number;
  patternHigh: number;
  impulseLookback: number;
  emaPeriod: number;
}

export function computeMomentumPullback(
  candles: readonly EfficiencyNoiseCandle[],
  options: MomentumPullbackOptions = {},
): MomentumPullbackResult {
  const impulseLookback = Math.round(clamp(Number(options.impulseLookback ?? 20), 5, 100));
  const emaPeriod = Math.round(clamp(Number(options.emaPeriod ?? 20), 5, 100));
  const pullbackMinBars = Math.round(clamp(Number(options.pullbackMinBars ?? 2), 1, 15));
  const pullbackMaxBars = Math.round(clamp(Number(options.pullbackMaxBars ?? 8), pullbackMinBars, 25));
  const requireVolContraction = options.requireVolContraction !== false;
  const requireTriggerVolExpansion = options.requireTriggerVolExpansion !== false;
  const maxEmaAtrDist = clamp(Number(options.maxEmaAtrDist ?? 2.0), 0, 10);
  const atrPeriod = Math.round(clamp(Number(options.atrPeriod ?? 14), 5, 50));
  const mode: EvalMode = options.mode === 'live' ? 'live' : 'completed';
  const endIdx = resolveEndIndex(candles, mode, options.endIdx);

  const minReq = Math.max(impulseLookback + pullbackMaxBars + 2, emaPeriod + 2, atrPeriod + 2);
  if (endIdx < minReq) {
    return {
      sufficientData: false,
      fired: false,
      side: null,
      stage: 0,
      stageLabel: 'SCANNING',
      impulsePassed: false,
      impulseBarAgo: null,
      impulseLevel: 0,
      pullbackPassed: false,
      pullbackBars: 0,
      pullbackMinBars,
      pullbackMaxBars,
      volContracted: false,
      triggerPassed: false,
      triggerVolExpanded: false,
      ema: 0,
      atr: 0,
      emaDistAtr: 0,
      maxEmaAtrDist,
      overExtended: false,
      triggerLevel: 0,
      evalClose: endIdx >= 0 ? Number(candles[endIdx].close) : 0,
      swingLow: 0,
      swingHigh: 0,
      patternLow: 0,
      patternHigh: 0,
      impulseLookback,
      emaPeriod,
    };
  }

  // Compute EMA series (only retaining values near tail for O(1) extra memory)
  const tailStart = Math.max(0, endIdx - pullbackMaxBars - 4);
  const emaTail = new Float64Array(endIdx - tailStart + 1);
  let sma = 0;
  for (let i = 0; i < emaPeriod; i++) sma += Number(candles[i].close) || 0;
  let ema = sma / emaPeriod;
  const k = 2 / (emaPeriod + 1);
  if (emaPeriod - 1 >= tailStart) emaTail[emaPeriod - 1 - tailStart] = ema;
  for (let i = emaPeriod; i <= endIdx; i++) {
    ema = Number(candles[i].close) * k + ema * (1 - k);
    if (i >= tailStart) emaTail[i - tailStart] = ema;
  }

  const { atr } = computeWilderAtrAt(candles, atrPeriod, endIdx);
  const safeAtr = atr > 1e-12 ? atr : Math.max(1e-8, Number(candles[endIdx].close) * 0.005);
  const evalBar = candles[endIdx];
  const prevBar = candles[endIdx - 1];
  const evalClose = Number(evalBar.close);
  const evalOpen = Number(evalBar.open);
  const evalVol = Math.max(0, Number(evalBar.volume ?? 0));
  const emaNow = emaTail[endIdx - tailStart];
  const emaDistAtr = Math.abs(evalClose - emaNow) / safeAtr;
  const overExtended = maxEmaAtrDist > 0 && emaDistAtr > maxEmaAtrDist;

  const isImpulseAt = (idx: number, dir: 'LONG' | 'SHORT'): { ok: boolean; level: number } => {
    if (idx < impulseLookback) return { ok: false, level: 0 };
    const bar = candles[idx];
    const c = Number(bar.close);
    const o = Number(bar.open);
    if (dir === 'LONG') {
      if (c <= o) return { ok: false, level: 0 };
      let maxH = -Infinity;
      for (let j = idx - impulseLookback; j < idx; j++) {
        const h = Number(candles[j].high);
        if (h > maxH) maxH = h;
      }
      return { ok: c > maxH, level: maxH };
    } else {
      if (c >= o) return { ok: false, level: 0 };
      let minL = Infinity;
      for (let j = idx - impulseLookback; j < idx; j++) {
        const l = Number(candles[j].low);
        if (l < minL) minL = l;
      }
      return { ok: c < minL, level: minL };
    }
  };

  const evaluateSide = (dir: 'LONG' | 'SHORT'): MomentumPullbackResult => {
    const triggerLevel = dir === 'LONG' ? Number(prevBar.high) : Number(prevBar.low);
    const triggerCandleOk = dir === 'LONG'
      ? (evalClose > evalOpen && evalClose > triggerLevel)
      : (evalClose < evalOpen && evalClose < triggerLevel);

    // 1. Check completed 3-stage setups: impulse at endIdx - pbBars - 1, pullback over pbBars, trigger at endIdx
    let bestPartial: MomentumPullbackResult | null = null;

    for (let pbBars = pullbackMinBars; pbBars <= pullbackMaxBars; pbBars++) {
      const impIdx = endIdx - pbBars - 1;
      const imp = isImpulseAt(impIdx, dir);
      if (!imp.ok) continue;

      const impBar = candles[impIdx];
      const impVol = Math.max(0, Number(impBar.volume ?? 0));
      let pbVolSum = 0;
      let swingLow = Number(evalBar.low);
      let swingHigh = Number(evalBar.high);
      let touchedNearEma = false;
      let structureBroken = false;

      for (let j = impIdx + 1; j < endIdx; j++) {
        const b = candles[j];
        const bl = Number(b.low);
        const bh = Number(b.high);
        const bc = Number(b.close);
        pbVolSum += Math.max(0, Number(b.volume ?? 0));
        if (bl < swingLow) swingLow = bl;
        if (bh > swingHigh) swingHigh = bh;

        const barEma = j >= tailStart ? emaTail[j - tailStart] : emaNow;
        if (dir === 'LONG') {
          if (bl <= barEma + 0.85 * safeAtr) touchedNearEma = true;
          if (bc < Number(impBar.low) - 0.75 * safeAtr) structureBroken = true;
        } else {
          if (bh >= barEma - 0.85 * safeAtr) touchedNearEma = true;
          if (bc > Number(impBar.high) + 0.75 * safeAtr) structureBroken = true;
        }
      }

      if (structureBroken) continue;
      const pbAvgVol = pbVolSum / pbBars;
      const hasVolData = impVol > 0 && pbAvgVol > 0;
      const volContracted = !hasVolData || pbAvgVol < impVol;
      const pullbackPassed = touchedNearEma && (!requireVolContraction || volContracted);
      const triggerVolExpanded = !hasVolData || evalVol > pbAvgVol;
      const triggerPassed = pullbackPassed && triggerCandleOk && (!requireTriggerVolExpansion || triggerVolExpanded);
      const fired = triggerPassed && !overExtended;

      const candidateRes: MomentumPullbackResult = {
        sufficientData: true,
        fired,
        side: fired ? dir : dir,
        stage: fired ? 3 : pullbackPassed ? 2 : 1,
        stageLabel: triggerPassed && overExtended
          ? 'OVER_EXTENDED'
          : fired
            ? 'TRIGGER_FIRED'
            : pullbackPassed
              ? 'PULLBACK'
              : 'IMPULSE',
        impulsePassed: true,
        impulseBarAgo: pbBars + 1,
        impulseLevel: imp.level,
        pullbackPassed,
        pullbackBars: pbBars,
        pullbackMinBars,
        pullbackMaxBars,
        volContracted,
        triggerPassed,
        triggerVolExpanded,
        ema: emaNow,
        atr: safeAtr,
        emaDistAtr: Number(emaDistAtr.toFixed(2)),
        maxEmaAtrDist,
        overExtended,
        triggerLevel,
        evalClose,
        swingLow,
        swingHigh,
        patternLow: swingLow,
        patternHigh: swingHigh,
        impulseLookback,
        emaPeriod,
      };

      if (fired) return candidateRes;
      if (!bestPartial || candidateRes.stage > bestPartial.stage) {
        bestPartial = candidateRes;
      }
    }

    // 2. Also detect live Stage 2 pullback in progress (impulse 1..pullbackMaxBars ago, currently pulling back)
    if (!bestPartial || bestPartial.stage < 2) {
      for (let barsSinceImp = 1; barsSinceImp <= pullbackMaxBars; barsSinceImp++) {
        const impIdx = endIdx - barsSinceImp;
        const imp = isImpulseAt(impIdx, dir);
        if (!imp.ok) continue;

        const impBar = candles[impIdx];
        const impVol = Math.max(0, Number(impBar.volume ?? 0));
        let pbVolSum = 0;
        let swingLow = Infinity;
        let swingHigh = -Infinity;
        let touchedNearEma = false;

        for (let j = impIdx + 1; j <= endIdx; j++) {
          const b = candles[j];
          const bl = Number(b.low);
          const bh = Number(b.high);
          pbVolSum += Math.max(0, Number(b.volume ?? 0));
          if (bl < swingLow) swingLow = bl;
          if (bh > swingHigh) swingHigh = bh;
          const barEma = j >= tailStart ? emaTail[j - tailStart] : emaNow;
          if (dir === 'LONG' ? bl <= barEma + 0.85 * safeAtr : bh >= barEma - 0.85 * safeAtr) {
            touchedNearEma = true;
          }
        }
        const pbAvgVol = pbVolSum / barsSinceImp;
        const hasVolData = impVol > 0 && pbAvgVol > 0;
        const volContracted = !hasVolData || pbAvgVol < impVol;
        const inPullbackWindow = barsSinceImp >= pullbackMinBars && touchedNearEma && (!requireVolContraction || volContracted);

        bestPartial = {
          sufficientData: true,
          fired: false,
          side: dir,
          stage: inPullbackWindow ? 2 : 1,
          stageLabel: inPullbackWindow ? 'PULLBACK' : 'IMPULSE',
          impulsePassed: true,
          impulseBarAgo: barsSinceImp,
          impulseLevel: imp.level,
          pullbackPassed: inPullbackWindow,
          pullbackBars: barsSinceImp,
          pullbackMinBars,
          pullbackMaxBars,
          volContracted,
          triggerPassed: false,
          triggerVolExpanded: false,
          ema: emaNow,
          atr: safeAtr,
          emaDistAtr: Number(emaDistAtr.toFixed(2)),
          maxEmaAtrDist,
          overExtended,
          triggerLevel,
          evalClose,
          swingLow: Number.isFinite(swingLow) ? swingLow : Number(evalBar.low),
          swingHigh: Number.isFinite(swingHigh) ? swingHigh : Number(evalBar.high),
          patternLow: Number.isFinite(swingLow) ? swingLow : Number(evalBar.low),
          patternHigh: Number.isFinite(swingHigh) ? swingHigh : Number(evalBar.high),
          impulseLookback,
          emaPeriod,
        };
        break;
      }
    }

    // 3. Check if an impulse just occurred on the current evaluation bar (Stage 1)
    if (!bestPartial) {
      const impNow = isImpulseAt(endIdx, dir);
      if (impNow.ok) {
        return {
          sufficientData: true,
          fired: false,
          side: dir,
          stage: 1,
          stageLabel: 'IMPULSE',
          impulsePassed: true,
          impulseBarAgo: 0,
          impulseLevel: impNow.level,
          pullbackPassed: false,
          pullbackBars: 0,
          pullbackMinBars,
          pullbackMaxBars,
          volContracted: false,
          triggerPassed: false,
          triggerVolExpanded: false,
          ema: emaNow,
          atr: safeAtr,
          emaDistAtr: Number(emaDistAtr.toFixed(2)),
          maxEmaAtrDist,
          overExtended,
          triggerLevel,
          evalClose,
          swingLow: Number(evalBar.low),
          swingHigh: Number(evalBar.high),
          patternLow: Number(evalBar.low),
          patternHigh: Number(evalBar.high),
          impulseLookback,
          emaPeriod,
        };
      }
    }

    if (bestPartial) return bestPartial;

    // Default scanning state
    let recentHigh = -Infinity;
    let recentLow = Infinity;
    for (let j = endIdx - impulseLookback; j < endIdx; j++) {
      const h = Number(candles[j].high);
      const l = Number(candles[j].low);
      if (h > recentHigh) recentHigh = h;
      if (l < recentLow) recentLow = l;
    }

    return {
      sufficientData: true,
      fired: false,
      side: null,
      stage: 0,
      stageLabel: 'SCANNING',
      impulsePassed: false,
      impulseBarAgo: null,
      impulseLevel: dir === 'LONG' ? recentHigh : recentLow,
      pullbackPassed: false,
      pullbackBars: 0,
      pullbackMinBars,
      pullbackMaxBars,
      volContracted: false,
      triggerPassed: false,
      triggerVolExpanded: false,
      ema: emaNow,
      atr: safeAtr,
      emaDistAtr: Number(emaDistAtr.toFixed(2)),
      maxEmaAtrDist,
      overExtended,
      triggerLevel,
      evalClose,
      swingLow: Number(evalBar.low),
      swingHigh: Number(evalBar.high),
      patternLow: Number(evalBar.low),
      patternHigh: Number(evalBar.high),
      impulseLookback,
      emaPeriod,
    };
  };

  if (options.preferredSide === 'LONG' || options.preferredSide === 'SHORT') {
    const res = evaluateSide(options.preferredSide);
    if (!res.fired) return { ...res, side: res.stage > 0 ? options.preferredSide : null };
    return res;
  }

  const longRes = evaluateSide('LONG');
  if (longRes.fired) return longRes;
  const shortRes = evaluateSide('SHORT');
  if (shortRes.fired) return shortRes;
  return longRes.stage >= shortRes.stage ? longRes : shortRes;
}

// ============================================================================
// 9. ATR-Based Pullback Swing Stop Loss (`sl_type: 'atr_swing'`)
// ============================================================================

export interface AtrSwingStopOptions {
  atrPeriod?: number;
  swingLookback?: number;
  bufferAtr?: number;
  minAtr?: number;
  maxAtr?: number;
  outOfBoundsAction?: 'clamp' | 'reject';
  patternLow?: number;
  patternHigh?: number;
  fallbackPct?: number;
  endIdx?: number;
}

export interface AtrSwingStopResult {
  sufficientData: boolean;
  slPrice: number;
  rawSlPrice: number;
  atr: number;
  swingExtreme: number;
  rawDistAtr: number;
  finalDistAtr: number;
  rawDistPct: number;
  finalDistPct: number;
  clamped: boolean;
  clampType: 'RAW' | 'MIN_CLAMP' | 'MAX_CLAMP' | 'REJECT' | 'FALLBACK';
  rejected: boolean;
  reason?: string;
}

export function computeAtrSwingStop(
  entryPrice: number,
  direction: 'LONG' | 'SHORT',
  candles: readonly EfficiencyNoiseCandle[],
  options: AtrSwingStopOptions = {},
): AtrSwingStopResult {
  const atrPeriod = Math.round(clamp(Number(options.atrPeriod ?? 14), 2, 100));
  const swingLookback = Math.round(clamp(Number(options.swingLookback ?? 8), 2, 50));
  const bufferAtr = clamp(Number(options.bufferAtr ?? 0.2), 0, 3);
  const minAtr = clamp(Number(options.minAtr ?? 1.2), 0.1, 10);
  const maxAtr = clamp(Number(options.maxAtr ?? 2.5), minAtr, 20);
  const action = options.outOfBoundsAction === 'reject' ? 'reject' : 'clamp';
  const fallbackPct = clamp(Number(options.fallbackPct ?? 0.8), 0.1, 10);

  const { sufficientData, atr } = computeWilderAtrAt(candles, atrPeriod, options.endIdx);
  if (!sufficientData || !Number.isFinite(entryPrice) || entryPrice <= 0 || atr <= 0) {
    const dist = entryPrice * (fallbackPct / 100);
    const slPrice = direction === 'LONG' ? entryPrice - dist : entryPrice + dist;
    return {
      sufficientData: false,
      slPrice,
      rawSlPrice: slPrice,
      atr: 0,
      swingExtreme: slPrice,
      rawDistAtr: 0,
      finalDistAtr: 0,
      rawDistPct: fallbackPct,
      finalDistPct: fallbackPct,
      clamped: false,
      clampType: 'FALLBACK',
      rejected: false,
      reason: 'ATR unavailable — fell back to fixed % SL',
    };
  }

  let swingExtreme: number | undefined = direction === 'LONG' ? options.patternLow : options.patternHigh;
  const validPattern =
    swingExtreme !== undefined &&
    Number.isFinite(swingExtreme) &&
    swingExtreme > 0 &&
    (direction === 'LONG' ? swingExtreme < entryPrice : swingExtreme > entryPrice);

  if (!validPattern) {
    const endIdx = resolveEndIndex(candles, 'completed', options.endIdx);
    const startIdx = Math.max(0, endIdx - swingLookback + 1);
    let ext = direction === 'LONG' ? Infinity : -Infinity;
    for (let i = startIdx; i <= endIdx; i++) {
      const val = direction === 'LONG' ? Number(candles[i].low) : Number(candles[i].high);
      if (direction === 'LONG' ? val < ext : val > ext) ext = val;
    }
    swingExtreme = Number.isFinite(ext) ? ext : (direction === 'LONG' ? entryPrice - atr : entryPrice + atr);
  }

  const rawSlPrice = direction === 'LONG'
    ? (swingExtreme as number) - bufferAtr * atr
    : (swingExtreme as number) + bufferAtr * atr;

  // Ensure stop is on the protective side of entry before bounds evaluation
  const rawDistance = direction === 'LONG'
    ? Math.max(0, entryPrice - rawSlPrice)
    : Math.max(0, rawSlPrice - entryPrice);
  const rawDistAtr = rawDistance / atr;
  const rawDistPct = (rawDistance / entryPrice) * 100;

  let finalDistAtr = rawDistAtr;
  let clampType: AtrSwingStopResult['clampType'] = 'RAW';
  let rejected = false;
  let reason: string | undefined;

  if (rawDistAtr < minAtr) {
    if (action === 'reject') {
      clampType = 'REJECT';
      rejected = true;
      reason = `ATR swing SL distance ${rawDistAtr.toFixed(2)} ATR below min ${minAtr.toFixed(2)} ATR`;
    } else {
      finalDistAtr = minAtr;
      clampType = 'MIN_CLAMP';
    }
  } else if (rawDistAtr > maxAtr) {
    if (action === 'reject') {
      clampType = 'REJECT';
      rejected = true;
      reason = `ATR swing SL distance ${rawDistAtr.toFixed(2)} ATR exceeds max ${maxAtr.toFixed(2)} ATR`;
    } else {
      finalDistAtr = maxAtr;
      clampType = 'MAX_CLAMP';
    }
  }

  const finalDistance = finalDistAtr * atr;
  const slPrice = direction === 'LONG' ? entryPrice - finalDistance : entryPrice + finalDistance;
  const finalDistPct = (finalDistance / entryPrice) * 100;

  return {
    sufficientData: true,
    slPrice,
    rawSlPrice,
    atr,
    swingExtreme: swingExtreme as number,
    rawDistAtr: Number(rawDistAtr.toFixed(2)),
    finalDistAtr: Number(finalDistAtr.toFixed(2)),
    rawDistPct: Number(rawDistPct.toFixed(2)),
    finalDistPct: Number(finalDistPct.toFixed(2)),
    clamped: clampType === 'MIN_CLAMP' || clampType === 'MAX_CLAMP',
    clampType,
    rejected,
    reason,
  };
}

// ============================================================================
// 10. MFE-Conditional Time Stop
// ============================================================================

export interface MfeTimeStopInput {
  entryTsMs: number;
  nowMs: number;
  intervalMs: number;
  maxRrAchieved?: number;
  currentRr?: number;
  timeStopCandles?: number;
  minMfeR?: number;
}

export interface MfeTimeStopResult {
  elapsedCandles: number;
  timeStopCandles: number;
  peakR: number;
  minMfeR: number;
  safe: boolean; // true once peakR >= minMfeR
  triggered: boolean;
  remainingCandles: number;
}

export function intervalStringToMs(interval: string | undefined | null): number {
  const s = String(interval || '5m').trim().toLowerCase();
  const match = s.match(/^(\d+)([mhdw])$/);
  if (!match) return 5 * 60 * 1000;
  const val = parseInt(match[1], 10) || 5;
  const unit = match[2];
  if (unit === 'm') return val * 60 * 1000;
  if (unit === 'h') return val * 60 * 60 * 1000;
  if (unit === 'd') return val * 24 * 60 * 60 * 1000;
  if (unit === 'w') return val * 7 * 24 * 60 * 60 * 1000;
  return 5 * 60 * 1000;
}

export function evaluateMfeTimeStop(input: MfeTimeStopInput): MfeTimeStopResult {
  const timeStopCandles = Math.max(1, Math.round(Number(input.timeStopCandles ?? 12)));
  const minMfeR = Math.max(0, Number(input.minMfeR ?? 0.5));
  const intervalMs = Math.max(1000, Number(input.intervalMs || 300000));
  const elapsedMs = Math.max(0, Number(input.nowMs || Date.now()) - Number(input.entryTsMs || 0));
  const elapsedCandles = input.entryTsMs > 0 ? Math.floor(elapsedMs / intervalMs) : 0;
  const peakR = Math.max(
    Number.isFinite(Number(input.maxRrAchieved)) ? Number(input.maxRrAchieved) : 0,
    Number.isFinite(Number(input.currentRr)) ? Number(input.currentRr) : 0,
  );
  const safe = peakR >= minMfeR;
  const triggered = !safe && elapsedCandles >= timeStopCandles;
  const remainingCandles = Math.max(0, timeStopCandles - elapsedCandles);

  return {
    elapsedCandles,
    timeStopCandles,
    peakR: Number(peakR.toFixed(2)),
    minMfeR: Number(minMfeR.toFixed(2)),
    safe,
    triggered,
    remainingCandles,
  };
}

// ============================================================================
// 11. VWAP Trend / Pullback / Reclaim Filter (O(N), zero slice)
// ============================================================================

export type VwapAnchorMode = 'utc_day' | 'rolling';
export type VwapFilterMode = 'trend_side' | 'band_pullback' | 'reclaim';

export interface VwapFilterOptions {
  anchor?: VwapAnchorMode;
  rollingPeriod?: number;
  filterMode?: VwapFilterMode;
  maxDistPct?: number; // 0 = no upper distance cap; >0 blocks entries stretched too far from VWAP
  mode?: EvalMode;
  endIdx?: number;
}

export interface VwapFilterResult {
  sufficientData: boolean;
  fired: boolean;
  rejected: boolean;
  vwap: number;
  prevVwap: number;
  price: number;
  distPct: number; // signed % distance from VWAP: (price - vwap) / vwap * 100
  absDistPct: number;
  onTrendSide: boolean;
  withinBand: boolean;
  reclaimed: boolean;
  anchor: VwapAnchorMode;
  filterMode: VwapFilterMode;
  maxDistPct: number;
  barsInAnchor: number;
  reason: string;
}

export function computeVwapFilter(
  candles: readonly EfficiencyNoiseCandle[],
  direction: 'LONG' | 'SHORT',
  options: VwapFilterOptions = {},
): VwapFilterResult {
  const anchor: VwapAnchorMode = options.anchor === 'rolling' ? 'rolling' : 'utc_day';
  const rollingPeriod = Math.round(clamp(Number(options.rollingPeriod ?? 50), 5, 500));
  const filterMode: VwapFilterMode =
    options.filterMode === 'band_pullback' || options.filterMode === 'reclaim'
      ? options.filterMode
      : 'trend_side';
  const maxDistPct = Math.max(0, Number(options.maxDistPct ?? (filterMode === 'band_pullback' ? 1.5 : 0)));
  const evalMode: EvalMode = options.mode === 'live' ? 'live' : 'completed';

  const lastIdx = resolveEndIndex(candles, evalMode, options.endIdx);
  if (lastIdx < 2) {
    return {
      sufficientData: false,
      fired: false,
      rejected: false,
      vwap: 0,
      prevVwap: 0,
      price: 0,
      distPct: 0,
      absDistPct: 0,
      onTrendSide: false,
      withinBand: true,
      reclaimed: false,
      anchor,
      filterMode,
      maxDistPct,
      barsInAnchor: 0,
      reason: 'Warming VWAP candles',
    };
  }

  let startIdx = 0;
  if (anchor === 'rolling') {
    startIdx = Math.max(0, lastIdx - rollingPeriod + 1);
  } else {
    // Anchor at UTC day start of the candle at lastIdx (fall back to rolling window if timestamps absent)
    const lastTs = Number(candles[lastIdx]?.time ?? 0);
    if (lastTs > 1e11) {
      const utcDayStart = Math.floor(lastTs / 86_400_000) * 86_400_000;
      startIdx = lastIdx;
      while (startIdx > 0 && Number(candles[startIdx - 1]?.time ?? 0) >= utcDayStart) {
        startIdx--;
      }
      // If right at midnight UTC with <3 bars, extend back slightly for numeric stability
      if (lastIdx - startIdx + 1 < 3) {
        startIdx = Math.max(0, lastIdx - Math.min(rollingPeriod, 20) + 1);
      }
    } else {
      startIdx = Math.max(0, lastIdx - rollingPeriod + 1);
    }
  }

  let cumPV = 0;
  let cumV = 0;
  let prevVwap = 0;
  let vwap = 0;

  for (let i = startIdx; i <= lastIdx; i++) {
    const c = candles[i];
    const h = Number(c.high);
    const l = Number(c.low);
    const cl = Number(c.close);
    if (!Number.isFinite(h) || !Number.isFinite(l) || !Number.isFinite(cl)) continue;
    const tp = (h + l + cl) / 3;
    const vol = Math.max(Number(c.volume) || 0, 1e-8);
    cumPV += tp * vol;
    cumV += vol;
    if (i === lastIdx - 1 && cumV > 0) {
      prevVwap = cumPV / cumV;
    }
    if (i === lastIdx && cumV > 0) {
      vwap = cumPV / cumV;
    }
  }

  if (vwap <= 0 || !Number.isFinite(vwap)) {
    return {
      sufficientData: false,
      fired: false,
      rejected: false,
      vwap: 0,
      prevVwap: 0,
      price: 0,
      distPct: 0,
      absDistPct: 0,
      onTrendSide: false,
      withinBand: true,
      reclaimed: false,
      anchor,
      filterMode,
      maxDistPct,
      barsInAnchor: lastIdx - startIdx + 1,
      reason: 'Invalid VWAP volume',
    };
  }

  if (prevVwap <= 0) prevVwap = vwap;
  const price = Number(candles[lastIdx].close);
  const prevClose = Number(candles[lastIdx - 1].close);
  const distPct = ((price - vwap) / vwap) * 100;
  const absDistPct = Math.abs(distPct);

  const isLong = direction === 'LONG';
  const onTrendSide = isLong ? price > vwap : price < vwap;
  const withinBand = maxDistPct <= 0 || absDistPct <= maxDistPct;
  const reclaimed = isLong
    ? (prevClose <= prevVwap && price > vwap)
    : (prevClose >= prevVwap && price < vwap);

  let fired = false;
  let rejected = false;
  let reason = '';

  if (filterMode === 'reclaim') {
    fired = reclaimed && withinBand;
    rejected = reclaimed && !withinBand;
    reason = fired
      ? `VWAP reclaim ${isLong ? 'above' : 'below'} (${distPct >= 0 ? '+' : ''}${distPct.toFixed(2)}%)`
      : rejected
        ? `VWAP reclaim extended (${absDistPct.toFixed(2)}% > ${maxDistPct}%)`
        : `Awaiting VWAP ${isLong ? 'bullish' : 'bearish'} reclaim (${distPct >= 0 ? '+' : ''}${distPct.toFixed(2)}%)`;
  } else if (filterMode === 'band_pullback') {
    fired = onTrendSide && withinBand;
    rejected = onTrendSide && !withinBand;
    reason = fired
      ? `VWAP pullback zone (${distPct >= 0 ? '+' : ''}${distPct.toFixed(2)}% ≤ ${maxDistPct}%)`
      : rejected
        ? `Extended from VWAP (${absDistPct.toFixed(2)}% > ${maxDistPct}% cap)`
        : `Price ${isLong ? 'below' : 'above'} VWAP (${distPct >= 0 ? '+' : ''}${distPct.toFixed(2)}%)`;
  } else {
    // trend_side (+ optional maxDistPct extension cap when > 0)
    fired = onTrendSide && withinBand;
    rejected = onTrendSide && !withinBand;
    reason = fired
      ? `Aligned ${isLong ? 'above' : 'below'} VWAP (${distPct >= 0 ? '+' : ''}${distPct.toFixed(2)}%)`
      : rejected
        ? `Aligned but extended from VWAP (${absDistPct.toFixed(2)}% > ${maxDistPct}%)`
        : `Counter-VWAP (${distPct >= 0 ? '+' : ''}${distPct.toFixed(2)}%)`;
  }

  return {
    sufficientData: true,
    fired,
    rejected,
    vwap,
    prevVwap,
    price,
    distPct: Number(distPct.toFixed(3)),
    absDistPct: Number(absDistPct.toFixed(3)),
    onTrendSide,
    withinBand,
    reclaimed,
    anchor,
    filterMode,
    maxDistPct,
    barsInAnchor: lastIdx - startIdx + 1,
    reason,
  };
}

// ============================================================================
// 12. Weighted 100-Point Multi-Factor Signal Scoring (O(1) over telemetry)
// ============================================================================

export interface SignalScoreWeights {
  htf_trend?: number;
  regime_quality?: number;
  pullback_quality?: number;
  volume_confirm?: number;
  relative_momentum?: number;
  liquidity_quality?: number;
}

export interface WeightedSignalScoreResult {
  total: number; // 0..100
  minScore: number;
  passed: boolean;
  breakdown: {
    htf_trend: { score: number; max: number };
    regime_quality: { score: number; max: number };
    pullback_quality: { score: number; max: number };
    volume_confirm: { score: number; max: number };
    relative_momentum: { score: number; max: number };
    liquidity_quality: { score: number; max: number };
  };
}

export interface WeightedScoreInput {
  details?: Record<string, any>;
  direction?: 'LONG' | 'SHORT';
  pctMove?: number;
  scanPctThreshold?: number;
  volume24h?: number;
  minVolumeUsdt?: number;
  spreadPct?: number;
  maxSpreadPct?: number;
  entryReadinessPct?: number;
  mtfSyncScore?: number;
  minScore?: number;
  weights?: SignalScoreWeights;
}

export function computeWeightedSignalScore(input: WeightedScoreInput): WeightedSignalScoreResult {
  const wRaw = input.weights || {};
  const wHtf = Math.max(0, Number(wRaw.htf_trend ?? 25));
  const wRegime = Math.max(0, Number(wRaw.regime_quality ?? 25));
  const wPullback = Math.max(0, Number(wRaw.pullback_quality ?? 20));
  const wVol = Math.max(0, Number(wRaw.volume_confirm ?? 15));
  const wMom = Math.max(0, Number(wRaw.relative_momentum ?? 10));
  const wLiq = Math.max(0, Number(wRaw.liquidity_quality ?? 5));
  const weightSum = Math.max(1, wHtf + wRegime + wPullback + wVol + wMom + wLiq);

  // Normalize weights to sum cleanly to 100
  const scale = 100 / weightSum;
  const mHtf = wHtf * scale;
  const mRegime = wRegime * scale;
  const mPullback = wPullback * scale;
  const mVol = wVol * scale;
  const mMom = wMom * scale;
  const mLiq = wLiq * scale;

  const details = input.details || {};
  const keys = Object.keys(details);
  const isLong = input.direction !== 'SHORT';

  // 1. HTF Trend (EMA Close / EMA Dual / EMA Slope / VWAP / Supertrend / MTF sync)
  let htfHits = 0;
  let htfSum = 0;
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const d = details[k];
    if (!d || d.insufficientData) continue;
    const base = k.replace(/_\d+$/, '');
    if (
      base === 'ema_close' ||
      base === 'ema_dual' ||
      base === 'ema_dual_close' ||
      base === 'ema_slope' ||
      base === 'vwap_filter' ||
      base === 'supertrend'
    ) {
      htfHits++;
      htfSum += d.fired && !d.rejected ? 1.0 : d.rejected ? 0.15 : 0.35;
    }
  }
  let htfRatio = htfHits > 0 ? htfSum / htfHits : 0.65;
  if (Number.isFinite(Number(input.mtfSyncScore)) && Number(input.mtfSyncScore) > 0) {
    const mtfR = clamp(Number(input.mtfSyncScore) / 100, 0, 1);
    htfRatio = htfHits > 0 ? htfRatio * 0.6 + mtfR * 0.4 : mtfR;
  }

  // 2. Market Regime Quality (ER, ADX, Choppiness, ATR Percentile)
  let regHits = 0;
  let regSum = 0;
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const d = details[k];
    if (!d || d.insufficientData) continue;
    const base = k.replace(/_\d+$/, '');
    if (base === 'er_filter' || base === 'efficiency_ratio') {
      const er = Number(d.er ?? d.value);
      const thr = Math.max(0.1, Number(d.threshold ?? 0.35));
      if (Number.isFinite(er)) {
        regHits++;
        regSum += clamp(er / Math.max(thr, 0.35), 0, 1.25) / 1.25;
      }
    } else if (base === 'adx') {
      const adx = Number(d.adx ?? d.value);
      const thr = Math.max(10, Number(d.threshold ?? 23));
      if (Number.isFinite(adx)) {
        regHits++;
        regSum += clamp(adx / (thr * 1.4), 0, 1);
      }
    } else if (base === 'choppiness') {
      const chop = Number(d.chop ?? d.value);
      const thr = Math.max(15, Number(d.threshold ?? 45));
      if (Number.isFinite(chop)) {
        regHits++;
        regSum += chop <= thr ? clamp(1 - (chop / Math.max(thr * 2, 60)) * 0.3, 0.7, 1) : clamp(1 - (chop - thr) / 30, 0, 0.65);
      }
    } else if (base === 'atr_percentile') {
      const p = Number(d.atr_percentile ?? d.value);
      const minP = Number(d.atr_pct_min ?? 30);
      const maxP = Number(d.atr_pct_max ?? 90);
      if (Number.isFinite(p)) {
        regHits++;
        if (p >= minP && p <= maxP) {
          const mid = (minP + maxP) * 0.5;
          const halfSpan = Math.max(10, (maxP - minP) * 0.5);
          regSum += clamp(1 - (Math.abs(p - mid) / halfSpan) * 0.2, 0.8, 1);
        } else {
          const dist = p < minP ? minP - p : p - maxP;
          regSum += clamp(0.6 - dist / 40, 0, 0.6);
        }
      }
    }
  }
  const regimeRatio = regHits > 0 ? clamp(regSum / regHits, 0, 1) : 0.65;

  // 3. Pullback Quality (momentum_pullback stage & EMA ATR dist, macd_pbc, or entryReadiness)
  let pbRatio = 0.6;
  const mpKey = keys.find((k) => k === 'momentum_pullback' || k.startsWith('momentum_pullback_'));
  if (mpKey && details[mpKey] && !details[mpKey].insufficientData) {
    const mp = details[mpKey];
    if (mp.over_extended) {
      pbRatio = 0.1;
    } else if (mp.fired) {
      const distAtr = Math.abs(Number(mp.ema_dist_atr ?? 0.5));
      const maxAtr = Math.max(0.5, Number(mp.max_ema_atr_dist ?? 2.0));
      // Closer to EMA 20 on continuation trigger = higher pullback quality
      pbRatio = clamp(1.0 - (distAtr / maxAtr) * 0.35, 0.65, 1.0);
    } else {
      const stage = Number(mp.mp_stage ?? 0);
      pbRatio = stage >= 2 ? 0.65 : stage === 1 ? 0.35 : 0.15;
    }
  } else if (Number.isFinite(Number(input.entryReadinessPct))) {
    pbRatio = clamp(Number(input.entryReadinessPct) / 100, 0, 1);
  }

  // 4. Volume Confirmation (relative_volume, momentum_pullback volume expansion, engulfing vol)
  let volHits = 0;
  let volSum = 0;
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const d = details[k];
    if (!d || d.insufficientData) continue;
    const base = k.replace(/_\d+$/, '');
    if (base === 'relative_volume') {
      const rvol = Number(d.rvol ?? d.value);
      const thr = Math.max(0.5, Number(d.threshold ?? 1.3));
      if (Number.isFinite(rvol)) {
        volHits++;
        volSum += clamp(rvol / (thr * 1.4), 0, 1);
      }
    } else if (base === 'momentum_pullback' && d.trigger_vol_expanding !== undefined) {
      volHits++;
      const expandBonus = d.trigger_vol_expanding ? 0.65 : 0.25;
      const contractBonus = d.pullback_vol_contracted ? 0.35 : 0.15;
      volSum += clamp(expandBonus + contractBonus, 0, 1);
    }
  }
  const volRatio = volHits > 0 ? clamp(volSum / volHits, 0, 1) : 0.6;

  // 5. Relative Momentum (24h/window move magnitude vs threshold, penalizing extreme >25% exhaustion)
  const absPct = Math.abs(Number(input.pctMove ?? 0));
  const thrPct = Math.max(0.5, Number(input.scanPctThreshold ?? 2.0));
  let momRatio = 0.5;
  if (absPct > 0) {
    const dirAligned = isLong ? Number(input.pctMove ?? 0) >= 0 : Number(input.pctMove ?? 0) <= 0;
    const magScore = absPct <= 20
      ? clamp(absPct / (thrPct * 2.5), 0.2, 1.0)
      : clamp(1.0 - (absPct - 20) / 40, 0.35, 0.9);
    momRatio = dirAligned ? magScore : magScore * 0.5;
  }

  // 6. Liquidity Quality (24h quote volume & bid-ask spread)
  const vol24 = Number(input.volume24h ?? 0);
  const minVol = Math.max(1_000_000, Number(input.minVolumeUsdt ?? 20_000_000));
  let liqRatio = vol24 > 0 ? clamp(Math.log10(Math.max(1, vol24 / minVol) * 10) / 2.2, 0.25, 1.0) : 0.7;
  if (Number.isFinite(Number(input.spreadPct)) && Number(input.spreadPct) > 0) {
    const maxSp = Math.max(0.01, Number(input.maxSpreadPct || 0.05));
    const spreadScore = clamp(1 - (Number(input.spreadPct) / (maxSp * 2)), 0, 1);
    liqRatio = liqRatio * 0.5 + spreadScore * 0.5;
  }

  const sHtf = Number((htfRatio * mHtf).toFixed(1));
  const sReg = Number((regimeRatio * mRegime).toFixed(1));
  const sPb = Number((pbRatio * mPullback).toFixed(1));
  const sVol = Number((volRatio * mVol).toFixed(1));
  const sMom = Number((momRatio * mMom).toFixed(1));
  const sLiq = Number((liqRatio * mLiq).toFixed(1));

  const total = Math.round(clamp(sHtf + sReg + sPb + sVol + sMom + sLiq, 0, 100));
  const minScore = Math.round(clamp(Number(input.minScore ?? 75), 0, 100));

  return {
    total,
    minScore,
    passed: total >= minScore,
    breakdown: {
      htf_trend: { score: sHtf, max: Number(mHtf.toFixed(1)) },
      regime_quality: { score: sReg, max: Number(mRegime.toFixed(1)) },
      pullback_quality: { score: sPb, max: Number(mPullback.toFixed(1)) },
      volume_confirm: { score: sVol, max: Number(mVol.toFixed(1)) },
      relative_momentum: { score: sMom, max: Number(mMom.toFixed(1)) },
      liquidity_quality: { score: sLiq, max: Number(mLiq.toFixed(1)) },
    },
  };
}

// ============================================================================
// 13. Watchlist Removal Buffer Hysteresis (O(N), zero-churn rank retention)
// ============================================================================

export function applyWatchlistRemovalBuffer<T extends { symbol: string }>(
  rankedUniverse: readonly T[],
  previousWatchlist: ReadonlySet<string> | null | undefined,
  maxSize: number,
  removalBufferRank: number,
): T[] {
  const limit = Math.max(1, Math.floor(maxSize || 25));
  if (!previousWatchlist || previousWatchlist.size === 0 || removalBufferRank <= limit) {
    return rankedUniverse.slice(0, limit);
  }

  const maxRankIdx = Math.min(rankedUniverse.length, Math.floor(removalBufferRank));
  const selected: T[] = [];
  const chosen = new Set<string>();

  // 1. Retain existing watchlist members that are still within [1..removalBufferRank]
  for (let i = 0; i < maxRankIdx && selected.length < limit; i++) {
    const item = rankedUniverse[i];
    if (item && previousWatchlist.has(item.symbol) && !chosen.has(item.symbol)) {
      selected.push(item);
      chosen.add(item.symbol);
    }
  }

  // 2. Fill remaining slots from highest-ranked fresh candidates
  for (let i = 0; i < rankedUniverse.length && selected.length < limit; i++) {
    const item = rankedUniverse[i];
    if (item && !chosen.has(item.symbol)) {
      selected.push(item);
      chosen.add(item.symbol);
    }
  }

  return selected;
}

