/**
 * MA-Compression Squeeze Breakout & Trailing Runner Utility.
 *
 * Captures the post-capitulation / volatility-squeeze base pattern (such as
 * BTC 1D around Jan 1, 2023):
 *  1. Fast MA (e.g. 20) and Slow MA (e.g. 50) converge tightly and flatten out
 *     over a prior compression box (spread <= maxSpreadPct).
 *  2. Volume contracts inside the base (optional dry-volume filter).
 *  3. Breakout candle closes beyond the compression box AND above/below both
 *     compressed MAs with expanding relative volume (RVOL >= minBreakoutRvol).
 *  4. When used as an EXIT signal (purpose = 'exit'), trails the winner behind
 *     the Fast MA (20 SMA or 20 EMA) so large trend moves are not choked out
 *     by tight lower-timeframe noise.
 *
 * Supports both SMA and EMA so users can choose whichever best fits their TF.
 */

export type MaCompressionType = 'ema' | 'sma';
export type MaCompressionMode = 'completed' | 'live';

export interface MaCompCandle {
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
  isFinal?: boolean;
  isClosed?: boolean;
}

export interface MaCompressionOptions {
  maType?: MaCompressionType;
  fastPeriod?: number;
  slowPeriod?: number;
  boxLookback?: number;         // prior compression box bars before trigger bar
  maxSpreadPct?: number;        // max |fast - slow| / slow * 100 in compression box
  maxSlowSlopePct?: number;     // max |slow[t-1] - slow[t-1-slopeBars]| / slow * 100 (0 = off)
  maxPriorVolRatio?: number;    // box avg vol / baseline avg vol (0 = off)
  minBreakoutRvol?: number;     // trigger vol / baseline avg vol (0 = off)
  exitBufferPct?: number;       // buffer below fast MA on exit trail (e.g. 0.5%)
  slBufferPct?: number;         // suggested SL buffer below box/trigger low
  mode?: MaCompressionMode;
}

export interface MaCompressionResult {
  sufficientData: boolean;
  maType: MaCompressionType;
  fastPeriod: number;
  slowPeriod: number;
  price: number;
  fastMa: number;
  slowMa: number;
  spreadPct: number;
  maxSpreadPct: number;
  slowSlopePct: number;
  boxHigh: number;
  boxLow: number;
  boxLookback: number;
  priorVolRatio: number;
  rvol: number;
  compressed: boolean;
  dryVolPassed: boolean;
  flatSlopePassed: boolean;
  breakoutPassed: boolean;
  volumeExpansionPassed: boolean;
  fired: boolean;
  exitTriggered: boolean;
  stage: 'INSUFFICIENT' | 'WIDE_TREND' | 'COILING' | 'READY_BREAKOUT' | 'BREAKOUT_FIRED' | 'EXIT_TRAIL_BROKEN' | 'RIDING_MA';
  slPrice: number;
  slDistancePct: number;
  reason: string;
}

function clamp(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return val < min ? min : val > max ? max : val;
}

function resolveEvalIndex(candles: readonly MaCompCandle[], mode: MaCompressionMode): number {
  const len = candles.length;
  if (len === 0) return -1;
  if (mode === 'live') return len - 1;
  const last = candles[len - 1];
  if (last && (last.isFinal === true || last.isClosed === true)) return len - 1;
  if (last && (last.isFinal === false || last.isClosed === false)) return Math.max(0, len - 2);
  return len >= 2 ? len - 2 : len - 1;
}

function computeSmaSeries(closes: number[], period: number): number[] {
  const out = new Array<number>(closes.length).fill(NaN);
  if (period <= 0 || closes.length < period) return out;
  let sum = 0;
  for (let i = 0; i < closes.length; i++) {
    sum += closes[i];
    if (i >= period) sum -= closes[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

function computeEmaSeries(closes: number[], period: number): number[] {
  const out = new Array<number>(closes.length).fill(NaN);
  if (period <= 0 || closes.length < period) return out;
  let seed = 0;
  for (let i = 0; i < period; i++) seed += closes[i];
  let ema = seed / period;
  out[period - 1] = ema;
  const k = 2 / (period + 1);
  for (let i = period; i < closes.length; i++) {
    ema = closes[i] * k + ema * (1 - k);
    out[i] = ema;
  }
  return out;
}

function computeMaSeries(closes: number[], period: number, maType: MaCompressionType): number[] {
  return maType === 'sma' ? computeSmaSeries(closes, period) : computeEmaSeries(closes, period);
}

/**
 * Computes round-trip fee drag as % of 1R risk distance.
 * Helper used by risk guards and tests (0.08% = standard taker round-trip).
 */
export function computeFeeDragPctOfRisk(
  entryPrice: number,
  stopLossPrice: number,
  roundTripFeePct = 0.08,
): number {
  const entry = Number(entryPrice);
  const sl = Number(stopLossPrice);
  const feePct = Math.max(0, Number(roundTripFeePct) || 0);
  if (!Number.isFinite(entry) || !Number.isFinite(sl) || entry <= 0 || sl <= 0 || entry === sl) {
    return Infinity;
  }
  const slDistPct = (Math.abs(entry - sl) / entry) * 100;
  if (slDistPct <= 0) return Infinity;
  return Number(((feePct / slDistPct) * 100).toFixed(2));
}

export function computeMaCompression(
  candles: readonly MaCompCandle[],
  side: 'LONG' | 'SHORT' = 'LONG',
  purpose: 'entry' | 'exit' = 'entry',
  options: MaCompressionOptions = {},
): MaCompressionResult {
  const maType: MaCompressionType = options.maType === 'sma' ? 'sma' : 'ema';
  const rawFast = Math.round(clamp(Number(options.fastPeriod ?? 20), 3, 200));
  const rawSlow = Math.round(clamp(Number(options.slowPeriod ?? 50), rawFast + 2, 400));
  const fastPeriod = rawFast;
  const slowPeriod = rawSlow;
  const boxLookback = Math.round(clamp(Number(options.boxLookback ?? 10), 3, 60));
  const maxSpreadPct = clamp(Number(options.maxSpreadPct ?? 2.0), 0.1, 20);
  const maxSlowSlopePct = Math.max(0, Number(options.maxSlowSlopePct ?? 1.5));
  const maxPriorVolRatio = Math.max(0, Number(options.maxPriorVolRatio ?? 0.95));
  const minBreakoutRvol = Math.max(0, Number(options.minBreakoutRvol ?? 1.4));
  const exitBufferPct = clamp(Number(options.exitBufferPct ?? 0.25), 0, 10);
  const slBufferPct = clamp(Number(options.slBufferPct ?? 0.3), 0, 10);
  const mode: MaCompressionMode = options.mode === 'live' ? 'live' : 'completed';

  const evalIdx = resolveEvalIndex(candles, mode);
  const minRequired = purpose === 'exit' ? fastPeriod + 1 : Math.max(slowPeriod + 3, boxLookback + 10);

  if (!Array.isArray(candles) || evalIdx < minRequired - 1 || !candles[evalIdx]) {
    const fallbackPrice = candles?.length ? Number(candles[candles.length - 1]?.close || 0) : 0;
    return {
      sufficientData: false,
      maType,
      fastPeriod,
      slowPeriod,
      price: fallbackPrice,
      fastMa: 0,
      slowMa: 0,
      spreadPct: 0,
      maxSpreadPct,
      slowSlopePct: 0,
      boxHigh: fallbackPrice,
      boxLow: fallbackPrice,
      boxLookback,
      priorVolRatio: 1,
      rvol: 1,
      compressed: false,
      dryVolPassed: false,
      flatSlopePassed: false,
      breakoutPassed: false,
      volumeExpansionPassed: false,
      fired: false,
      exitTriggered: false,
      stage: 'INSUFFICIENT',
      slPrice: fallbackPrice,
      slDistancePct: 0,
      reason: `Need >= ${minRequired} bars for ${maType.toUpperCase()}(${fastPeriod}/${slowPeriod})`,
    };
  }

  const closes = candles.slice(0, evalIdx + 1).map((c) => Number(c.close || 0));
  const fastSeries = computeMaSeries(closes, fastPeriod, maType);
  const slowSeries = computeMaSeries(closes, slowPeriod, maType);

  const cur = candles[evalIdx];
  const price = Number(cur.close || 0);
  const fastMa = fastSeries[evalIdx];
  const slowMa = slowSeries[evalIdx];

  // EXIT MODE: HTF Fast MA Trail (e.g., close below 1D/4H 20 SMA/EMA)
  if (purpose === 'exit') {
    const buf = exitBufferPct / 100;
    const exitLevel = side === 'LONG' ? fastMa * (1 - buf) : fastMa * (1 + buf);
    const exitTriggered = side === 'LONG' ? price < exitLevel : price > exitLevel;
    const distPct = fastMa > 0 ? ((price - fastMa) / fastMa) * 100 : 0;
    return {
      sufficientData: true,
      maType,
      fastPeriod,
      slowPeriod,
      price: Number(price.toFixed(6)),
      fastMa: Number(fastMa.toFixed(6)),
      slowMa: Number(slowMa.toFixed(6)),
      spreadPct: slowMa > 0 ? Number(((Math.abs(fastMa - slowMa) / slowMa) * 100).toFixed(2)) : 0,
      maxSpreadPct,
      slowSlopePct: 0,
      boxHigh: price,
      boxLow: price,
      boxLookback,
      priorVolRatio: 1,
      rvol: 1,
      compressed: false,
      dryVolPassed: true,
      flatSlopePassed: true,
      breakoutPassed: false,
      volumeExpansionPassed: true,
      fired: exitTriggered,
      exitTriggered,
      stage: exitTriggered ? 'EXIT_TRAIL_BROKEN' : 'RIDING_MA',
      slPrice: Number(exitLevel.toFixed(6)),
      slDistancePct: Number(Math.abs(distPct).toFixed(2)),
      reason: exitTriggered
        ? `Closed ${side === 'LONG' ? 'below' : 'above'} ${maType.toUpperCase()}(${fastPeriod}) trail (${price.toFixed(4)} vs ${exitLevel.toFixed(4)})`
        : `Holding trend: ${distPct >= 0 ? '+' : ''}${distPct.toFixed(2)}% vs ${maType.toUpperCase()}(${fastPeriod})`,
    };
  }

  // ENTRY MODE: Check prior compression box (ending at evalIdx - 1)
  const boxEnd = evalIdx - 1;
  const boxStart = Math.max(0, boxEnd - boxLookback + 1);
  let boxHigh = -Infinity;
  let boxLow = Infinity;
  let boxVolSum = 0;
  let boxCount = 0;
  let maxBoxSpread = 0;
  let spreadSum = 0;
  let spreadCount = 0;

  for (let i = boxStart; i <= boxEnd; i++) {
    const c = candles[i];
    if (!c) continue;
    boxHigh = Math.max(boxHigh, Number(c.high || c.close || 0));
    boxLow = Math.min(boxLow, Number(c.low || c.close || 0));
    boxVolSum += Math.max(0, Number(c.volume || 0));
    boxCount += 1;
    const f = fastSeries[i];
    const s = slowSeries[i];
    if (Number.isFinite(f) && Number.isFinite(s) && s > 0) {
      const sp = (Math.abs(f - s) / s) * 100;
      spreadSum += sp;
      spreadCount += 1;
      if (sp > maxBoxSpread) maxBoxSpread = sp;
    }
  }

  // Measure compression spread right before the trigger candle (last bar of the coil)
  const prevFast = fastSeries[boxEnd];
  const prevSlow = slowSeries[boxEnd];
  const coilSpreadPct =
    Number.isFinite(prevFast) && Number.isFinite(prevSlow) && prevSlow > 0
      ? (Math.abs(prevFast - prevSlow) / prevSlow) * 100
      : spreadCount > 0
        ? spreadSum / spreadCount
        : Infinity;

  const compressed = coilSpreadPct <= maxSpreadPct;

  // Check slow MA flatness over 5 bars prior to trigger
  const slopeBars = Math.min(5, boxLookback);
  const slopeIdx = Math.max(0, boxEnd - slopeBars);
  const slopeAnchor = slowSeries[slopeIdx];
  const slowSlopePct =
    Number.isFinite(prevSlow) && Number.isFinite(slopeAnchor) && slopeAnchor > 0
      ? ((prevSlow - slopeAnchor) / slopeAnchor) * 100
      : 0;
  const flatSlopePassed = maxSlowSlopePct <= 0 || Math.abs(slowSlopePct) <= maxSlowSlopePct;

  // Volume baseline across 20 bars prior to compression box (fallback to available bars prior to evalIdx)
  const volBaseEnd = Math.max(0, boxStart - 1);
  const volBaseStart = Math.max(0, volBaseEnd - 29);
  let baseVolSum = 0;
  let baseVolCount = 0;
  for (let i = volBaseStart; i <= volBaseEnd; i++) {
    const v = Math.max(0, Number(candles[i]?.volume || 0));
    if (v > 0) {
      baseVolSum += v;
      baseVolCount += 1;
    }
  }
  const boxAvgVol = boxCount > 0 ? boxVolSum / boxCount : 0;
  // If insufficient history before the box, fall back to box+prior average
  let avgBaselineVol = baseVolCount >= 5 ? baseVolSum / baseVolCount : boxAvgVol;
  if (avgBaselineVol <= 0) avgBaselineVol = 1;

  const curVol = Math.max(0, Number(cur.volume || 0));
  const priorVolRatio = boxAvgVol > 0 ? boxAvgVol / avgBaselineVol : 1;
  const dryVolPassed = maxPriorVolRatio <= 0 || baseVolCount < 5 || priorVolRatio <= maxPriorVolRatio;

  const rvolRef = boxAvgVol > 0 ? boxAvgVol : avgBaselineVol;
  const rvol = rvolRef > 0 ? curVol / rvolRef : 1;
  const volumeExpansionPassed = minBreakoutRvol <= 0 || rvol >= minBreakoutRvol;

  const breakoutPassed =
    side === 'LONG'
      ? price > boxHigh && price > fastMa && price > slowMa
      : price < boxLow && price < fastMa && price < slowMa;

  const fired = compressed && flatSlopePassed && dryVolPassed && breakoutPassed && volumeExpansionPassed;

  // Structural stop: below retest/breakout candle low (or box low for wider protection)
  const rawSlAnchor = side === 'LONG' ? Math.min(Number(cur.low || price), boxLow > 0 ? Math.max(boxLow, price * 0.94) : Number(cur.low || price)) : Math.max(Number(cur.high || price), boxHigh > 0 ? Math.min(boxHigh, price * 1.06) : Number(cur.high || price));
  const slBuf = slBufferPct / 100;
  const slPrice = side === 'LONG' ? rawSlAnchor * (1 - slBuf) : rawSlAnchor * (1 + slBuf);
  const slDistancePct = price > 0 ? (Math.abs(price - slPrice) / price) * 100 : 0;

  let stage: MaCompressionResult['stage'] = 'WIDE_TREND';
  if (fired) stage = 'BREAKOUT_FIRED';
  else if (compressed && flatSlopePassed && dryVolPassed) stage = 'READY_BREAKOUT';
  else if (compressed) stage = 'COILING';

  let reason: string;
  if (fired) {
    reason = `${maType.toUpperCase()}(${fastPeriod}/${slowPeriod}) squeeze breakout: spread ${coilSpreadPct.toFixed(2)}% ≤ ${maxSpreadPct}% · RVOL ${rvol.toFixed(2)}x`;
  } else if (!compressed) {
    reason = `${maType.toUpperCase()} spread too wide (${coilSpreadPct.toFixed(2)}% > ${maxSpreadPct}%)`;
  } else if (!flatSlopePassed) {
    reason = `Slow ${maType.toUpperCase()}(${slowPeriod}) still sloping (${slowSlopePct.toFixed(2)}%)`;
  } else if (!dryVolPassed) {
    reason = `Box volume not contracted (${priorVolRatio.toFixed(2)}x > ${maxPriorVolRatio}x)`;
  } else if (!breakoutPassed) {
    reason = `Coiled (${coilSpreadPct.toFixed(2)}%) — waiting for close ${side === 'LONG' ? '>' : '<'} ${side === 'LONG' ? boxHigh.toFixed(4) : boxLow.toFixed(4)}`;
  } else {
    reason = `Breakout lacks volume (RVOL ${rvol.toFixed(2)}x < ${minBreakoutRvol}x)`;
  }

  return {
    sufficientData: true,
    maType,
    fastPeriod,
    slowPeriod,
    price: Number(price.toFixed(6)),
    fastMa: Number(fastMa.toFixed(6)),
    slowMa: Number(slowMa.toFixed(6)),
    spreadPct: Number(coilSpreadPct.toFixed(2)),
    maxSpreadPct,
    slowSlopePct: Number(slowSlopePct.toFixed(2)),
    boxHigh: Number(boxHigh.toFixed(6)),
    boxLow: Number(boxLow.toFixed(6)),
    boxLookback,
    priorVolRatio: Number(priorVolRatio.toFixed(2)),
    rvol: Number(rvol.toFixed(2)),
    compressed,
    dryVolPassed,
    flatSlopePassed,
    breakoutPassed,
    volumeExpansionPassed,
    fired,
    exitTriggered: false,
    stage,
    slPrice: Number(slPrice.toFixed(6)),
    slDistancePct: Number(slDistancePct.toFixed(2)),
    reason,
  };
}
