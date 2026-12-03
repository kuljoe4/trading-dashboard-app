import type { Candle } from './kline_store.service';
import { computeDualEmaArrays } from './htfEmaCross';

export type MacdPullbackCountMode = 'zero_trough' | 'slope_pullback';

export interface EmaDualCrossAnchorResult {
  aligned: boolean;
  crossFound: boolean;
  exactCrossFound: boolean;
  crossIndex: number;
  crossTime?: number;
}

export interface MacdPullbackGate {
  key: 'pullback_limit';
  label: string;
  passed: boolean;
  rejected: boolean;
  value: string;
}

export interface MacdPullbackEvaluation {
  enabled: boolean;
  mode: MacdPullbackCountMode;
  maxPullbacks: number;
  count: number;
  exceeded: boolean;
  anchorFound: boolean;
  anchorAligned: boolean;
  exactCrossFound: boolean;
  searchingCross?: boolean;
  historyExhausted?: boolean;
  historyBarsChecked?: number;
  anchorLabel: string;
  anchorCrossTime?: number;
  gate: MacdPullbackGate;
}

/**
 * Converts a Binance interval string (e.g. '1m', '5m', '1h', '4h', '1d', '1w') to milliseconds.
 */
export function parseIntervalToMs(interval: string): number {
  const raw = String(interval || '1m').trim().toLowerCase();
  const unit = raw.slice(-1);
  const num = parseInt(raw.slice(0, -1), 10) || 1;
  switch (unit) {
    case 'm':
      return num * 60_000;
    case 'h':
      return num * 3_600_000;
    case 'd':
      return num * 86_400_000;
    case 'w':
      return num * 7 * 86_400_000;
    default:
      return 60_000;
  }
}

export function normalizeMacdPullbackMode(
  raw: unknown,
  defaultMode: MacdPullbackCountMode = 'zero_trough',
): MacdPullbackCountMode {
  const s = String(raw ?? '').trim().toLowerCase();
  if (s === 'slope_pullback' || s === 'slope' || s === 'pullback') {
    return 'slope_pullback';
  }
  if (s === 'zero_trough' || s === 'trough' || s === 'color_flip' || s === 'zero_line') {
    return 'zero_trough';
  }
  return defaultMode;
}

/**
 * Finds the most recent EMA Dual crossover candle matching `side` ('LONG' = fast > slow, 'SHORT' = fast < slow).
 * Returns `aligned: false` if the current (or last closed when `useClosedOnly` is true) EMA Dual is not on `side`.
 * When `exactCrossFound` is true, an actual crossover occurred within the loaded candle window;
 * when `exactCrossFound` is false, EMA Dual remained aligned from `minIdx` through `endIdx` (cross predates buffer).
 */
export function findLatestEmaDualCross(
  candles: Candle[],
  fastPeriod: number,
  slowPeriod: number,
  side: 'LONG' | 'SHORT',
  useClosedOnly: boolean = false,
): EmaDualCrossAnchorResult {
  const safeFast = Math.max(1, Math.floor(fastPeriod) || 9);
  const safeSlow = Math.max(1, Math.floor(slowPeriod) || 21);
  const endIdx = useClosedOnly ? candles.length - 2 : candles.length - 1;
  const minIdx = Math.max(safeFast, safeSlow) - 1;

  if (!candles || endIdx < minIdx || endIdx < 0) {
    return { aligned: false, crossFound: false, exactCrossFound: false, crossIndex: -1 };
  }

  const { fastEma, slowEma } = computeDualEmaArrays(candles, safeFast, safeSlow);
  const isAlignedAt = (i: number): boolean =>
    side === 'SHORT' ? fastEma[i] < slowEma[i] : fastEma[i] > slowEma[i];

  if (!isAlignedAt(endIdx)) {
    return { aligned: false, crossFound: false, exactCrossFound: false, crossIndex: -1 };
  }

  for (let i = endIdx; i > minIdx; i--) {
    const currAligned = isAlignedAt(i);
    const prevAligned = isAlignedAt(i - 1);
    if (currAligned && !prevAligned) {
      return {
        aligned: true,
        crossFound: true,
        exactCrossFound: true,
        crossIndex: i,
        crossTime: candles[i]?.time,
      };
    }
  }

  // Already aligned throughout the available EMA window: anchor at earliest valid EMA bar
  return {
    aligned: true,
    crossFound: true,
    exactCrossFound: false,
    crossIndex: minIdx,
    crossTime: candles[minIdx]?.time,
  };
}

/**
 * Counts distinct MACD histogram troughs or slope pullbacks occurring at/after `anchorStartTime`.
 *
 * - `zero_trough`:
 *     LONG: counts distinct Red (< 0) trough waves after seeing favorable Green (> 0).
 *     SHORT: counts distinct Green (> 0) peak waves after seeing favorable Red (< 0).
 * - `slope_pullback`:
 *     LONG: counts distinct histogram contraction waves (hist[i] < hist[i-1]) after seeing expansion (hist[i] > hist[i-1]).
 *     SHORT: counts distinct histogram upward contraction waves (hist[i] > hist[i-1]) after seeing expansion (hist[i] < hist[i-1]).
 */
export function countMacdPullbacksSince(
  candles: Candle[],
  histogram: number[],
  macdStartIdx: number,
  anchorStartTime: number,
  side: 'LONG' | 'SHORT',
  mode: MacdPullbackCountMode,
  endBarIdx?: number,
): number {
  if (!candles || !histogram || histogram.length === 0 || candles.length === 0) {
    return 0;
  }

  const histLen = histogram.length;
  const effectiveEnd = Math.min(
    histLen - 1,
    endBarIdx !== undefined ? endBarIdx : histLen - 1,
  );
  if (effectiveEnd < 0) return 0;

  // Map histogram indices to candle timestamps (supports mocked short histograms in unit tests)
  const candleOffset = candles.length - histLen;
  const safeMacdStart = Math.max(0, Math.min(macdStartIdx, effectiveEnd));

  // Find the first histogram index whose candle timestamp >= anchorStartTime
  let startIdx = -1;
  for (let i = safeMacdStart; i <= effectiveEnd; i++) {
    const cIdx = i + candleOffset;
    const cTime = cIdx >= 0 && cIdx < candles.length ? candles[cIdx]?.time : undefined;
    if (cTime === undefined || cTime >= anchorStartTime) {
      startIdx = i;
      break;
    }
  }

  if (startIdx === -1 || startIdx > effectiveEnd) {
    return 0;
  }

  if (mode === 'zero_trough') {
    const isFav = (v: number): boolean => (side === 'SHORT' ? v < 0 : v > 0);
    const isOpp = (v: number): boolean => (side === 'SHORT' ? v > 0 : v < 0);

    let seenFavorable = startIdx > safeMacdStart && isFav(histogram[startIdx - 1]);
    let inTrough = false;
    let count = 0;

    for (let i = startIdx; i <= effectiveEnd; i++) {
      const v = histogram[i];
      if (isFav(v)) {
        seenFavorable = true;
        inTrough = false;
      } else if (isOpp(v)) {
        if (seenFavorable && !inTrough) {
          count++;
          inTrough = true;
        }
      }
    }
    return count;
  }

  // mode === 'slope_pullback'
  const isExpanding = (idx: number): boolean =>
    side === 'SHORT'
      ? histogram[idx] < histogram[idx - 1]
      : histogram[idx] > histogram[idx - 1];
  const isContracting = (idx: number): boolean =>
    side === 'SHORT'
      ? histogram[idx] > histogram[idx - 1]
      : histogram[idx] < histogram[idx - 1];

  const firstIdx = Math.max(startIdx, safeMacdStart + 1);
  if (firstIdx > effectiveEnd) return 0;

  let seenExpansion = firstIdx > safeMacdStart + 1 && isExpanding(firstIdx - 1);
  let inPullback = false;
  let count = 0;

  for (let i = firstIdx; i <= effectiveEnd; i++) {
    if (isExpanding(i)) {
      seenExpansion = true;
      inPullback = false;
    } else if (isContracting(i)) {
      if (seenExpansion && !inPullback) {
        count++;
        inPullback = true;
      }
    }
  }

  return count;
}

export function buildPullbackLimitGate(params: {
  mode: MacdPullbackCountMode;
  maxPullbacks: number;
  count: number;
  exceeded: boolean;
  anchorAligned: boolean;
  anchorFound: boolean;
  exactCrossFound?: boolean;
  searchingCross?: boolean;
  anchorLabel: string;
}): MacdPullbackGate {
  const unitWord = params.mode === 'slope_pullback' ? 'Pullbacks' : 'Troughs';
  const label = `${unitWord} ≤ ${params.maxPullbacks} (${params.anchorLabel})`;
  if (!params.anchorAligned) {
    return {
      key: 'pullback_limit',
      label,
      passed: false,
      rejected: false,
      value: 'Awaiting EMA Dual',
    };
  }
  if (params.searchingCross && !params.exceeded) {
    return {
      key: 'pullback_limit',
      label,
      passed: false,
      rejected: false,
      value: 'Locating cross…',
    };
  }
  if (!params.anchorFound) {
    return {
      key: 'pullback_limit',
      label,
      passed: true,
      rejected: false,
      value: `0 / ${params.maxPullbacks}`,
    };
  }
  const approxPrefix = params.exactCrossFound === false ? '+' : '';
  return {
    key: 'pullback_limit',
    label,
    passed: !params.exceeded,
    rejected: params.exceeded,
    value: `#${params.count}${approxPrefix} / ${params.maxPullbacks}`,
  };
}
