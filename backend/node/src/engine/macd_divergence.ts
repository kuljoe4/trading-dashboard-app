import { Candle } from './kline_store.service';

export type MacdDivConvMode = 'all' | 'both' | 'regular' | 'hidden' | 'convergence';

export type MacdPatternType =
  | 'bullish_regular'
  | 'bearish_regular'
  | 'bullish_hidden'
  | 'bearish_hidden'
  | 'bullish_convergence'
  | 'bearish_convergence';

export type MacdPatternCategory = 'regular' | 'hidden' | 'convergence';

export interface MacdPivotPoint {
  index: number;
  time: number;
  price: number;
  macd: number;
  histogram: number;
}

export interface MacdScoreBreakdown {
  slope: number; // 0..35
  confirmation: number; // 0..25
  freshness: number; // 0..25
  spacing: number; // 0..15
}

export interface MacdPatternResult {
  pattern: MacdPatternType;
  category: MacdPatternCategory;
  direction: 'LONG' | 'SHORT';
  score: number; // 0..100
  breakdown: MacdScoreBreakdown;
  pivot1: MacdPivotPoint;
  pivot2: MacdPivotPoint;
  barsAgo: number;
  spanBars: number;
  priceDeltaPct: number;
  macdDeltaNorm: number;
  crossedZero: boolean;
  label: string;
  shortLabel: string;
  description: string;
}

export interface MacdSeriesData {
  macdLine: number[];
  signalLine: number[];
  histogram: number[];
}

export interface DetectMacdPatternOptions {
  mode?: MacdDivConvMode;
  pivotWindow?: number; // 2 (tight), 3 (balanced), 5 (wide)
  lookbackBars?: number; // default 60
  preferredSide?: 'LONG' | 'SHORT' | 'BOTH';
}

const PATTERN_LABELS: Record<MacdPatternType, { label: string; shortLabel: string }> = {
  bullish_regular: { label: 'Bullish Regular Divergence', shortLabel: 'Bull Reg' },
  bearish_regular: { label: 'Bearish Regular Divergence', shortLabel: 'Bear Reg' },
  bullish_hidden: { label: 'Bullish Hidden Divergence', shortLabel: 'Bull Hid' },
  bearish_hidden: { label: 'Bearish Hidden Divergence', shortLabel: 'Bear Hid' },
  bullish_convergence: { label: 'Bullish MACD Convergence', shortLabel: 'Bull Conv' },
  bearish_convergence: { label: 'Bearish MACD Convergence', shortLabel: 'Bear Conv' },
};

/**
 * Pure, single-pass O(N) MACD computation for standalone callers (e.g. server.ts / ranker).
 */
export function computeMacdSeries(
  closes: number[],
  fast = 12,
  slow = 26,
  signalPeriod = 9,
): MacdSeriesData {
  const n = closes.length;
  const macdLine = new Array<number>(n).fill(NaN);
  const signalLine = new Array<number>(n).fill(NaN);
  const histogram = new Array<number>(n).fill(NaN);
  if (n < Math.max(fast, slow) + signalPeriod) {
    return { macdLine, signalLine, histogram };
  }

  const kFast = 2 / (fast + 1);
  const kSlow = 2 / (slow + 1);
  const kSig = 2 / (signalPeriod + 1);

  let fastEma = 0;
  let slowEma = 0;
  let sigEma = 0;
  let sigSeedSum = 0;
  let sigCount = 0;

  let fastSum = 0;
  let slowSum = 0;

  for (let i = 0; i < n; i++) {
    const c = closes[i];
    if (i < fast) {
      fastSum += c;
      if (i === fast - 1) fastEma = fastSum / fast;
    } else {
      fastEma = c * kFast + fastEma * (1 - kFast);
    }

    if (i < slow) {
      slowSum += c;
      if (i === slow - 1) slowEma = slowSum / slow;
    } else {
      slowEma = c * kSlow + slowEma * (1 - kSlow);
    }

    if (i >= slow - 1) {
      const m = fastEma - slowEma;
      macdLine[i] = m;
      if (sigCount < signalPeriod) {
        sigSeedSum += m;
        sigCount++;
        if (sigCount === signalPeriod) {
          sigEma = sigSeedSum / signalPeriod;
          signalLine[i] = sigEma;
          histogram[i] = m - sigEma;
        }
      } else {
        sigEma = m * kSig + sigEma * (1 - kSig);
        signalLine[i] = sigEma;
        histogram[i] = m - sigEma;
      }
    }
  }

  return { macdLine, signalLine, histogram };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Pure, deterministic O(N) MACD Divergence & Convergence detector and 0-100 scorer.
 *
 * Uses confirmed non-repainting local pivots (left = pivotWindow, right = pivotWindow)
 * over the trailing closed candles (default 60 bars) to evaluate:
 *  - Regular Divergence (Bullish / Bearish reversal)
 *  - Hidden Divergence (Bullish / Bearish trend continuation)
 *  - Convergence / Compression (Coiling price + MACD contracting toward zero line)
 */
export function detectMacdDivConvPattern(
  candles: Candle[],
  macdData: MacdSeriesData,
  opts: DetectMacdPatternOptions = {},
): MacdPatternResult | null {
  const n = candles.length;
  const { macdLine, histogram } = macdData;
  if (n < 28 || macdLine.length !== n || histogram.length !== n) return null;

  const mode: MacdDivConvMode = opts.mode || 'all';
  const pivotW = clamp(Math.floor(Number(opts.pivotWindow) || 3), 2, 5);
  const lookback = clamp(Math.floor(Number(opts.lookbackBars) || 64), 30, 140);
  const preferredSide = opts.preferredSide || 'BOTH';

  // Work strictly on confirmed bars up to last index (avoid repainting pivot right-wing)
  const lastIdx = n - 1;
  const startIdx = Math.max(pivotW, n - lookback);
  const maxPivotIdx = lastIdx - pivotW;
  if (maxPivotIdx <= startIdx + 4) return null;

  // Compute robust MACD scale (mean absolute MACD across window) for scale-free normalization
  let macdAbsSum = 0;
  let macdValidCount = 0;
  for (let i = startIdx; i <= lastIdx; i++) {
    const m = macdLine[i];
    if (Number.isFinite(m)) {
      macdAbsSum += Math.abs(m);
      macdValidCount++;
    }
  }
  if (macdValidCount < 15) return null;
  const macdScale = Math.max(1e-10, macdAbsSum / macdValidCount);

  const swingLows: number[] = [];
  const swingHighs: number[] = [];

  for (let i = startIdx; i <= maxPivotIdx; i++) {
    if (!Number.isFinite(macdLine[i]) || !Number.isFinite(histogram[i])) continue;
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

  const candidates: MacdPatternResult[] = [];

  const scoreDivergence = (
    p1Idx: number,
    p2Idx: number,
    pattern: MacdPatternType,
    category: 'regular' | 'hidden',
    direction: 'LONG' | 'SHORT',
  ) => {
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

    // 1. Slope Contrast (0..35): combines magnitude of price swing and opposing MACD swing
    const priceMag = Math.min(1, Math.abs(priceDeltaPct) / 2.2);
    const macdMag = Math.min(1, Math.abs(macdDeltaNorm) / 1.15);
    const slopePts = Math.round(clamp((priceMag * 0.42 + macdMag * 0.58) * 35, 8, 35));

    // 2. Zero-line & Histogram Confirmation (0..25)
    let crossedZero = false;
    for (let j = p1Idx + 1; j < p2Idx; j++) {
      const mj = macdLine[j];
      if (!Number.isFinite(mj)) continue;
      if ((m1 < 0 && mj > 0) || (m1 > 0 && mj < 0)) {
        crossedZero = true;
        break;
      }
    }
    const histImproving =
      direction === 'LONG' ? latestHist > prevHist || latestHist > h2 : latestHist < prevHist || latestHist < h2;
    const histFlipped = direction === 'LONG' ? latestHist > 0 && h2 < 0 : latestHist < 0 && h2 > 0;
    const confirmPts = Math.round(
      clamp((histImproving ? 12 : 4) + (histFlipped ? 7 : 0) + (crossedZero ? 6 : 2), 4, 25),
    );

    // 3. Freshness (0..25): 1..4 bars since P2 confirmed = near full points, smooth decay after
    const effectiveAge = Math.max(0, barsAgo - pivotW);
    const freshnessPts = Math.round(clamp(25 - effectiveAge * 2.4, 5, 25));

    // 4. Pivot Spacing Quality (0..15): ideal 8..34 bars
    let spacingPts = 15;
    if (spanBars < 8) spacingPts = Math.round(8 + ((spanBars - 5) / 3) * 7);
    else if (spanBars > 34) spacingPts = Math.round(clamp(15 - ((spanBars - 34) / 21) * 8, 6, 15));

    const score = clamp(slopePts + confirmPts + freshnessPts + spacingPts, 0, 100);
    const meta = PATTERN_LABELS[pattern];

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

  // Evaluate Bullish Divergences on swing lows (compare latest low against up to 3 preceding lows)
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

      // Bullish Regular: Price Lower Low + MACD Higher Low (ideally MACD negative on P1)
      if (allowRegular && p2 < p1 * 0.9992 && m2 > m1 + macdScale * 0.08 && m1 < macdScale * 0.25) {
        scoreDivergence(p1Idx, p2Idx, 'bullish_regular', 'regular', 'LONG');
      }
      // Bullish Hidden: Price Higher Low + MACD Lower Low
      if (allowHidden && p2 > p1 * 1.0008 && m2 < m1 - macdScale * 0.08) {
        scoreDivergence(p1Idx, p2Idx, 'bullish_hidden', 'hidden', 'LONG');
      }
    }
  }

  // Evaluate Bearish Divergences on swing highs (compare latest high against up to 3 preceding highs)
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

      // Bearish Regular: Price Higher High + MACD Lower High (ideally MACD positive on P1)
      if (allowRegular && p2 > p1 * 1.0008 && m2 < m1 - macdScale * 0.08 && m1 > -macdScale * 0.25) {
        scoreDivergence(p1Idx, p2Idx, 'bearish_regular', 'regular', 'SHORT');
      }
      // Bearish Hidden: Price Lower High + MACD Higher High
      if (allowHidden && p2 < p1 * 0.9992 && m2 > m1 + macdScale * 0.08) {
        scoreDivergence(p1Idx, p2Idx, 'bearish_hidden', 'hidden', 'SHORT');
      }
    }
  }

  // Evaluate Convergence / Compression (MACD contracting toward zero line with shrinking histogram energy)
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
        const macdNearZero = Math.abs(macdLine[lastIdx]) <= macdScale * 0.65;

        if (histCompression >= 0.22 && rangeCompression >= 0.1 && macdNearZero) {
          const direction: 'LONG' | 'SHORT' =
            latestHist >= prevHist ? 'LONG' : 'SHORT';
          if (preferredSide === 'BOTH' || preferredSide === direction) {
            const pattern: MacdPatternType =
              direction === 'LONG' ? 'bullish_convergence' : 'bearish_convergence';
            const slopePts = Math.round(clamp((histCompression * 0.65 + rangeCompression * 0.35) * 42, 10, 35));
            const confirmPts = Math.round(
              clamp((1 - Math.abs(macdLine[lastIdx]) / (macdScale * 0.8)) * 16 + (Math.abs(latestHist) < avgEarlyH * 0.45 ? 9 : 4), 6, 25),
            );
            const freshnessPts = 22;
            const spacingPts = 12;
            const score = clamp(slopePts + confirmPts + freshnessPts + spacingPts, 0, 100);
            const meta = PATTERN_LABELS[pattern];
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
              macdDeltaNorm: Number(((macdLine[p2Idx] - macdLine[p1Idx]) / macdScale).toFixed(2)),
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

  // Pick strongest pattern (score DESC, then fresher barsAgo ASC)
  candidates.sort((a, b) => b.score - a.score || a.barsAgo - b.barsAgo);
  return candidates[0];
}
