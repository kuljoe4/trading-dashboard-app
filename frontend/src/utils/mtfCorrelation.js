/**
 * Pure, zero-dependency Multi-Timeframe (15m / 1h / 4h) Momentum Sync &
 * Pairwise Return Correlation Matrix engine.
 *
 * Shared by server.ts and frontend client utilities (0 extra exchange API calls —
 * evaluates already-warmed RAM kline buffers on demand).
 */

export const MTF_INTERVALS = ['15m', '1h', '4h'];

export const MTF_WEIGHTS = {
  '15m': 0.25,
  '1h': 0.35,
  '4h': 0.40,
};

const DEADBAND_SCORE = 14;

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function round(v, decimals = 2) {
  if (!Number.isFinite(v)) return 0;
  const p = 10 ** decimals;
  return Math.round(v * p) / p;
}

function computeEmaSeries(closes, period) {
  const len = closes.length;
  const out = new Array(len).fill(null);
  if (len === 0) return out;
  const p = Math.max(2, Math.floor(period));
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
        ema = sum / (i + 1);
        out[i] = ema;
      }
    } else {
      ema = v * k + ema * (1 - k);
      out[i] = ema;
    }
  }
  return out;
}

function computeRsiLast(closes, period = 14) {
  if (!Array.isArray(closes) || closes.length < 3) return 50;
  const p = Math.min(period, closes.length - 1);
  let gains = 0;
  let losses = 0;
  for (let i = 1; i <= p; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff >= 0) gains += diff;
    else losses -= diff;
  }
  let avgGain = gains / p;
  let avgLoss = losses / p;
  for (let i = p + 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const g = diff > 0 ? diff : 0;
    const l = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (p - 1) + g) / p;
    avgLoss = (avgLoss * (p - 1) + l) / p;
  }
  if (avgLoss === 0) return avgGain === 0 ? 50 : 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

/**
 * Computes log-returns series from a candle list.
 */
export function extractLogReturns(candles, maxCount = 36) {
  if (!Array.isArray(candles) || candles.length < 2) return [];
  const startIdx = Math.max(1, candles.length - maxCount);
  const returns = [];
  for (let i = startIdx; i < candles.length; i++) {
    const prev = Number(candles[i - 1]?.close);
    const curr = Number(candles[i]?.close);
    if (Number.isFinite(prev) && Number.isFinite(curr) && prev > 0 && curr > 0) {
      returns.push(Math.log(curr / prev));
    } else {
      returns.push(0);
    }
  }
  return returns;
}

/**
 * Exact Pearson correlation coefficient r in [-1, +1] for two equal/trailing numeric series.
 */
export function computePearsonCorrelation(seriesA, seriesB, minSamples = 8) {
  if (!Array.isArray(seriesA) || !Array.isArray(seriesB)) return null;
  const n = Math.min(seriesA.length, seriesB.length);
  if (n < minSamples) return null;

  const offA = seriesA.length - n;
  const offB = seriesB.length - n;

  let sumA = 0;
  let sumB = 0;
  for (let i = 0; i < n; i++) {
    sumA += seriesA[offA + i];
    sumB += seriesB[offB + i];
  }
  const meanA = sumA / n;
  const meanB = sumB / n;

  let cov = 0;
  let varA = 0;
  let varB = 0;
  for (let i = 0; i < n; i++) {
    const da = seriesA[offA + i] - meanA;
    const db = seriesB[offB + i] - meanB;
    cov += da * db;
    varA += da * da;
    varB += db * db;
  }

  const denom = Math.sqrt(varA * varB);
  if (!Number.isFinite(denom) || denom <= 1e-12) return 0;
  return round(clamp(cov / denom, -1, 1), 3);
}

/**
 * Evaluates a single timeframe's normalized momentum (-100..+100), RSI-14, EMA(9/21) spread,
 * ROC %, and directional label for a symbol's klines.
 */
export function evaluateTimeframeMomentum(candles, lookback = 36) {
  if (!Array.isArray(candles) || candles.length < 10) {
    return {
      available: false,
      score: 0,
      direction: 'neutral',
      pctChange: 0,
      rsi14: 50,
      emaSpreadPct: 0,
      rocZScore: 0,
      bars: Array.isArray(candles) ? candles.length : 0,
      returns: [],
    };
  }

  const closes = candles.map((c) => Number(c?.close)).filter((v) => Number.isFinite(v) && v > 0);
  if (closes.length < 10) {
    return {
      available: false,
      score: 0,
      direction: 'neutral',
      pctChange: 0,
      rsi14: 50,
      emaSpreadPct: 0,
      rocZScore: 0,
      bars: closes.length,
      returns: [],
    };
  }

  const returns = extractLogReturns(candles, lookback);
  const rocBars = Math.min(8, Math.max(3, Math.floor(closes.length / 4)));
  const lastClose = closes[closes.length - 1];
  const baseClose = closes[Math.max(0, closes.length - 1 - rocBars)];
  const pctChange = baseClose > 0 ? ((lastClose - baseClose) / baseClose) * 100 : 0;

  // Volatility-normalized z-score of recent ROC so high-vol and low-vol assets share one scale
  let meanRet = 0;
  for (let i = 0; i < returns.length; i++) meanRet += returns[i];
  meanRet = returns.length > 0 ? meanRet / returns.length : 0;
  let variance = 0;
  for (let i = 0; i < returns.length; i++) {
    const d = returns[i] - meanRet;
    variance += d * d;
  }
  const stdRet = returns.length > 1 ? Math.sqrt(variance / (returns.length - 1)) : 0.005;
  const expectedWindowVolPct = Math.max(0.12, stdRet * Math.sqrt(rocBars) * 100);
  const rocZScore = clamp(pctChange / expectedWindowVolPct, -3.5, 3.5);

  const emaFast = computeEmaSeries(closes, 9);
  const emaSlow = computeEmaSeries(closes, 21);
  const lastFast = emaFast[emaFast.length - 1] ?? lastClose;
  const lastSlow = emaSlow[emaSlow.length - 1] ?? lastClose;
  const prevFast = emaFast[Math.max(0, emaFast.length - 4)] ?? lastFast;
  const emaSpreadPct = lastSlow > 0 ? ((lastFast - lastSlow) / lastSlow) * 100 : 0;
  const emaSlopePct = prevFast > 0 ? ((lastFast - prevFast) / prevFast) * 100 : 0;

  const rsi14 = computeRsiLast(closes, 14);

  // Composite normalized momentum score in [-100, +100]
  const rocComponent = Math.tanh(rocZScore / 1.35) * 100;
  const emaComponent = Math.tanh((emaSpreadPct * 1.85 + emaSlopePct * 2.2) / Math.max(0.35, expectedWindowVolPct * 0.9)) * 100;
  const rsiComponent = clamp(((rsi14 - 50) / 28) * 100, -100, 100);

  const score = round(clamp(0.42 * rocComponent + 0.35 * emaComponent + 0.23 * rsiComponent, -100, 100), 1);
  const direction = score >= DEADBAND_SCORE ? 'bull' : score <= -DEADBAND_SCORE ? 'bear' : 'neutral';

  return {
    available: true,
    score,
    direction,
    pctChange: round(pctChange, 2),
    rsi14: round(rsi14, 1),
    emaSpreadPct: round(emaSpreadPct, 3),
    rocZScore: round(rocZScore, 2),
    bars: closes.length,
    returns,
  };
}

/**
 * Correlates rolling momentum persistence between a faster timeframe and a slower timeframe
 * (e.g., 15m -> 1h or 1h -> 4h) by aggregating faster returns into blocks matching the slower interval.
 */
export function computeCrossTimeframeCorrelation(fastReturns, slowReturns, aggregationRatio = 4, minSamples = 6) {
  if (!Array.isArray(fastReturns) || !Array.isArray(slowReturns)) return null;
  if (fastReturns.length < aggregationRatio * minSamples || slowReturns.length < minSamples) {
    return computePearsonCorrelation(fastReturns, slowReturns, Math.min(minSamples, 6));
  }

  const bucketCount = Math.min(Math.floor(fastReturns.length / aggregationRatio), slowReturns.length);
  if (bucketCount < minSamples) return null;

  const fastAgg = [];
  const fastStart = fastReturns.length - bucketCount * aggregationRatio;
  for (let b = 0; b < bucketCount; b++) {
    let sum = 0;
    const base = fastStart + b * aggregationRatio;
    for (let k = 0; k < aggregationRatio; k++) {
      sum += fastReturns[base + k];
    }
    fastAgg.push(sum);
  }
  const slowAligned = slowReturns.slice(slowReturns.length - bucketCount);
  return computePearsonCorrelation(fastAgg, slowAligned, minSamples);
}

/**
 * Evaluates a single symbol across 15m, 1h, and 4h intervals.
 */
export function evaluateSymbolMtfSync(symbol, candlesByInterval = {}, options = {}) {
  const lookback = Math.min(100, Math.max(12, Math.floor(Number(options.lookback ?? 36))));
  const tfMetrics = {};
  let latestPrice = Number(options.price) || 0;

  for (const tf of MTF_INTERVALS) {
    const candles = candlesByInterval[tf] || [];
    if (!latestPrice && candles.length > 0) {
      const c = Number(candles[candles.length - 1]?.close);
      if (Number.isFinite(c) && c > 0) latestPrice = c;
    }
    tfMetrics[tf] = evaluateTimeframeMomentum(candles, lookback);
  }

  const m15 = tfMetrics['15m'];
  const h1 = tfMetrics['1h'];
  const h4 = tfMetrics['4h'];

  const bullCount = MTF_INTERVALS.filter((tf) => tfMetrics[tf].direction === 'bull').length;
  const bearCount = MTF_INTERVALS.filter((tf) => tfMetrics[tf].direction === 'bear').length;

  let syncState = 'neutral';
  let syncLabel = 'Neutral / Flat';
  if (bullCount === 3) {
    syncState = 'bull_sync';
    syncLabel = 'Full Bull Sync';
  } else if (bearCount === 3) {
    syncState = 'bear_sync';
    syncLabel = 'Full Bear Sync';
  } else if (bullCount > 0 && bearCount > 0) {
    syncState = 'divergent';
    syncLabel = 'Divergent / Chop';
  } else if (bullCount >= 2) {
    syncState = 'partial_bull';
    syncLabel = 'Partial Bull (2/3)';
  } else if (bearCount >= 2) {
    syncState = 'partial_bear';
    syncLabel = 'Partial Bear (2/3)';
  } else if (bullCount === 1) {
    syncState = 'weak_bull';
    syncLabel = 'Early Bull (1/3)';
  } else if (bearCount === 1) {
    syncState = 'weak_bear';
    syncLabel = 'Early Bear (1/3)';
  }

  const weightedSigned =
    MTF_WEIGHTS['15m'] * m15.score +
    MTF_WEIGHTS['1h'] * h1.score +
    MTF_WEIGHTS['4h'] * h4.score;
  const weightedAbs =
    MTF_WEIGHTS['15m'] * Math.abs(m15.score) +
    MTF_WEIGHTS['1h'] * Math.abs(h1.score) +
    MTF_WEIGHTS['4h'] * Math.abs(h4.score);

  // Agreement ratio is 1.0 when all timeframes point the same way, drops toward 0 when conflicting
  const agreementRatio = weightedAbs > 1 ? Math.abs(weightedSigned) / weightedAbs : 0;
  const fullSyncBonus = syncState === 'bull_sync' || syncState === 'bear_sync' ? 12 : 0;
  const divergencePenalty = syncState === 'divergent' ? 0.55 : 1.0;

  const syncScore = round(
    clamp(Math.abs(weightedSigned) * (0.45 + 0.55 * agreementRatio) * divergencePenalty + fullSyncBonus, 0, 100),
    1
  );

  const r15_1h = computeCrossTimeframeCorrelation(m15.returns, h1.returns, 4, 6);
  const r1h_4h = computeCrossTimeframeCorrelation(h1.returns, h4.returns, 4, 6);
  const corrSamples = [r15_1h, r1h_4h].filter((v) => typeof v === 'number' && Number.isFinite(v));
  const avgTfCorr = corrSamples.length > 0
    ? round(corrSamples.reduce((a, b) => a + b, 0) / corrSamples.length, 3)
    : null;

  return {
    symbol,
    price: latestPrice,
    syncState,
    syncLabel,
    syncScore,
    compositeScore: round(weightedSigned, 1),
    agreementPct: round(agreementRatio * 100, 0),
    bullCount,
    bearCount,
    tfCorr: {
      m15_h1: r15_1h,
      h1_h4: r1h_4h,
      avg: avgTfCorr,
    },
    timeframes: {
      '15m': {
        available: m15.available,
        score: m15.score,
        direction: m15.direction,
        pctChange: m15.pctChange,
        rsi14: m15.rsi14,
        emaSpreadPct: m15.emaSpreadPct,
        rocZScore: m15.rocZScore,
      },
      '1h': {
        available: h1.available,
        score: h1.score,
        direction: h1.direction,
        pctChange: h1.pctChange,
        rsi14: h1.rsi14,
        emaSpreadPct: h1.emaSpreadPct,
        rocZScore: h1.rocZScore,
      },
      '4h': {
        available: h4.available,
        score: h4.score,
        direction: h4.direction,
        pctChange: h4.pctChange,
        rsi14: h4.rsi14,
        emaSpreadPct: h4.emaSpreadPct,
        rocZScore: h4.rocZScore,
      },
    },
    _returns: {
      '15m': m15.returns,
      '1h': h1.returns,
      '4h': h4.returns,
    },
  };
}

/**
 * Builds the complete Multi-Timeframe Momentum Sync + Cross-Asset Pairwise Correlation Matrix.
 *
 * @param {Array<{ symbol: string, price?: number, candlesByInterval: Record<string, Array> }>} entries
 * @param {{ lookback?: number, maxPairwiseSymbols?: number }} options
 */
export function buildMtfCorrelationMatrix(entries = [], options = {}) {
  const lookback = Math.min(100, Math.max(12, Math.floor(Number(options.lookback ?? 36))));
  const maxPairwiseSymbols = Math.min(12, Math.max(2, Math.floor(Number(options.maxPairwiseSymbols ?? 10))));

  const evaluated = entries.map((entry) =>
    evaluateSymbolMtfSync(entry.symbol, entry.candlesByInterval, {
      lookback,
      price: entry.price,
    })
  );

  // Sort by strongest synchronized momentum first, then absolute composite score
  evaluated.sort((a, b) => {
    const aFull = a.syncState === 'bull_sync' || a.syncState === 'bear_sync' ? 1 : 0;
    const bFull = b.syncState === 'bull_sync' || b.syncState === 'bear_sync' ? 1 : 0;
    if (bFull !== aFull) return bFull - aFull;
    if (b.syncScore !== a.syncScore) return b.syncScore - a.syncScore;
    return Math.abs(b.compositeScore) - Math.abs(a.compositeScore) || a.symbol.localeCompare(b.symbol);
  });

  const pairEntries = evaluated.slice(0, maxPairwiseSymbols);
  const pairSymbols = pairEntries.map((e) => e.symbol);
  const n = pairEntries.length;

  const matrices = {
    '15m': Array.from({ length: n }, () => new Array(n).fill(null)),
    '1h': Array.from({ length: n }, () => new Array(n).fill(null)),
    '4h': Array.from({ length: n }, () => new Array(n).fill(null)),
    blended: Array.from({ length: n }, () => new Array(n).fill(null)),
  };

  const highCorrPairs = [];
  let pairwiseSum = 0;
  let pairwiseCount = 0;

  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (i === j) {
        matrices['15m'][i][j] = 1;
        matrices['1h'][i][j] = 1;
        matrices['4h'][i][j] = 1;
        matrices.blended[i][j] = 1;
        continue;
      }
      if (j < i) {
        matrices['15m'][i][j] = matrices['15m'][j][i];
        matrices['1h'][i][j] = matrices['1h'][j][i];
        matrices['4h'][i][j] = matrices['4h'][j][i];
        matrices.blended[i][j] = matrices.blended[j][i];
        continue;
      }

      const r15 = computePearsonCorrelation(pairEntries[i]._returns['15m'], pairEntries[j]._returns['15m'], 8);
      const r1h = computePearsonCorrelation(pairEntries[i]._returns['1h'], pairEntries[j]._returns['1h'], 8);
      const r4h = computePearsonCorrelation(pairEntries[i]._returns['4h'], pairEntries[j]._returns['4h'], 8);

      matrices['15m'][i][j] = r15;
      matrices['1h'][i][j] = r1h;
      matrices['4h'][i][j] = r4h;

      let wSum = 0;
      let valSum = 0;
      if (r15 !== null) {
        valSum += r15 * MTF_WEIGHTS['15m'];
        wSum += MTF_WEIGHTS['15m'];
      }
      if (r1h !== null) {
        valSum += r1h * MTF_WEIGHTS['1h'];
        wSum += MTF_WEIGHTS['1h'];
      }
      if (r4h !== null) {
        valSum += r4h * MTF_WEIGHTS['4h'];
        wSum += MTF_WEIGHTS['4h'];
      }

      const blended = wSum > 0 ? round(valSum / wSum, 3) : null;
      matrices.blended[i][j] = blended;

      if (blended !== null) {
        pairwiseSum += blended;
        pairwiseCount++;
        if (Math.abs(blended) >= 0.7) {
          highCorrPairs.push({
            a: pairSymbols[i],
            b: pairSymbols[j],
            r: blended,
            r15,
            r1h,
            r4h,
          });
        }
      }
    }
  }

  highCorrPairs.sort((a, b) => Math.abs(b.r) - Math.abs(a.r));

  let bullSyncCount = 0;
  let bearSyncCount = 0;
  let partialSyncCount = 0;
  let divergentCount = 0;
  let neutralCount = 0;
  let compositeSum = 0;

  const cleanRows = evaluated.map((row) => {
    if (row.syncState === 'bull_sync') bullSyncCount++;
    else if (row.syncState === 'bear_sync') bearSyncCount++;
    else if (row.syncState === 'partial_bull' || row.syncState === 'partial_bear') partialSyncCount++;
    else if (row.syncState === 'divergent') divergentCount++;
    else neutralCount++;
    compositeSum += row.compositeScore;

    const { _returns, ...publicRow } = row;
    return publicRow;
  });

  const avgComposite = cleanRows.length > 0 ? round(compositeSum / cleanRows.length, 1) : 0;
  const marketBias = avgComposite >= 12 ? 'bullish' : avgComposite <= -12 ? 'bearish' : 'mixed';

  return {
    intervals: [...MTF_INTERVALS],
    lookback,
    scannedCount: cleanRows.length,
    summary: {
      totalSymbols: cleanRows.length,
      bullSyncCount,
      bearSyncCount,
      partialSyncCount,
      divergentCount,
      neutralCount,
      avgCompositeScore: avgComposite,
      avgPairwiseCorr: pairwiseCount > 0 ? round(pairwiseSum / pairwiseCount, 3) : null,
      highCorrPairsCount: highCorrPairs.length,
      marketBias,
    },
    rows: cleanRows,
    pairwise: {
      symbols: pairSymbols,
      matrices,
      highCorrPairs: highCorrPairs.slice(0, 10),
    },
    generatedAt: Date.now(),
  };
}
