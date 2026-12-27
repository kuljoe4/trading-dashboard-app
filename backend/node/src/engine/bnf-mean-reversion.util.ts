/**
 * BNF (Takashi Kotegawa) Mean-Reversion Swing Strategy & Sector Laggard Utilities.
 *
 * Implements the 4-step mean-reversion execution model:
 *  1. Oversold deviation rate below the 25-day (or 20-day US) moving average,
 *     adjusted for market sentiment regime and stock volatility tier.
 *  2. Selling exhaustion confirmation: relative volume spike paired with either
 *     a long lower rejection wick OR steady price absorption on elevated volume.
 *  3. Strict stop-loss anchored just below the signal candle's lower wick tip
 *     with backward position sizing from maximum dollar risk.
 *  4. Take-profit exit target reverting back toward the moving average (0% deviation),
 *     with momentum-stall sensitivity.
 *
 * Bonus: Sector Laggard sympathy detection across correlated peer groups.
 */

export interface BnfCandle {
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
  time?: number;
  openTime?: number;
  timestamp?: number;
  isFinal?: boolean;
  isClosed?: boolean;
}

export type BnfMarketRegime = 'bull' | 'neutral' | 'bear' | 'panic';
export type BnfVolatilityTier = 'mega_cap' | 'standard' | 'high_vol';
export type BnfEvalMode = 'completed' | 'live';

export interface BnfDeviationOptions {
  maPeriod?: number;
  baseThresholdPct?: number; // positive number, e.g. 20 means -20% deviation
  marketRegime?: BnfMarketRegime;
  volatilityTier?: BnfVolatilityTier;
  useRegimeAdjustments?: boolean;
  minRvol?: number;
  minLowerWickPct?: number;
  steadyBodyMaxPct?: number; // max candle body % of range for "holding steady" absorption
  slBufferPct?: number; // buffer below lower wick tip (e.g. 0.5%)
  exitTargetDeviationPct?: number; // e.g. -1.0 means exit within 1% below MA, 0 means exact MA
  mode?: BnfEvalMode;
  side?: 'LONG' | 'SHORT';
}

export interface BnfDeviationResult {
  sufficientData: boolean;
  maPeriod: number;
  sma: number;
  price: number;
  evalOpen: number;
  evalHigh: number;
  evalLow: number;
  evalClose: number;
  evalVolume: number;
  avgVolume: number;
  deviationPct: number; // ((close - sma) / sma) * 100
  baseThresholdPct: number;
  regimeExtraPct: number;
  volatilityExtraPct: number;
  effectiveThresholdPct: number; // negative, e.g. -20 or -30
  distanceToThresholdPct: number; // negative means already past threshold (more oversold)
  oversoldPassed: boolean;
  rvol: number;
  minRvol: number;
  volumeSpikePassed: boolean;
  candleRange: number;
  lowerWick: number;
  upperWick: number;
  bodySize: number;
  lowerWickPct: number; // % of total candle range
  upperWickPct: number;
  bodyPct: number;
  closeLocationPct: number; // 0 = closed at low, 100 = closed at high
  wickRejectionPassed: boolean;
  steadyAbsorptionPassed: boolean;
  exhaustionConfirmed: boolean;
  eodConfirmed: boolean;
  fired: boolean;
  stage: 'INSUFFICIENT' | 'EXTENDED' | 'APPROACHING' | 'OVERSOLD_WAIT' | 'EXHAUSTION_READY';
  stageLabel: string;
  slPrice: number;
  slDistancePct: number;
  targetPrice: number;
  targetUpsidePct: number;
  rewardToRisk: number;
  reason: string;
}

export interface BnfExitResult {
  sufficientData: boolean;
  sma: number;
  price: number;
  deviationPct: number;
  targetDeviationPct: number;
  distanceToMaPct: number;
  momentumSlopePct: number; // short-term 3-bar ROC
  momentumState: 'STRONG_UP' | 'NEUTRAL' | 'STALLING';
  shouldExit: boolean;
  exitAction: 'HOLD' | 'HOLD_MOMENTUM' | 'EXIT_EARLY_STALL' | 'EXIT_AT_MA';
  reason: string;
}

export interface BnfPositionSizeResult {
  accountCapital: number;
  riskPct: number;
  maxRiskDollars: number;
  entryPrice: number;
  stopLossPrice: number;
  stopDistancePct: number;
  positionNotional: number;
  quantity: number;
  exposurePct: number;
  targetPrice: number | null;
  projectedProfitDollars: number | null;
  rewardToRisk: number | null;
  valid: boolean;
}

export interface BnfSectorPeerInput {
  symbol: string;
  sector: string;
  price: number;
  changePct: number;
  volume24h?: number;
  deviationPct?: number;
  sma?: number;
  exhaustionReady?: boolean;
}

export interface BnfSectorGroup {
  sector: string;
  leader: BnfSectorPeerInput;
  leaderSurgeActive: boolean;
  avgChangePct: number;
  spreadPct: number;
  laggards: Array<BnfSectorPeerInput & { gapToLeaderPct: number; sympathyScore: number; isLaggard: boolean }>;
  peers: Array<BnfSectorPeerInput & { gapToLeaderPct: number; sympathyScore: number; isLaggard: boolean }>;
}

export interface BnfPayoffExpectancyResult {
  winRatePct: number;
  avgLossUsd: number;
  avgWinUsd: number;
  payoffRatio: number;
  expectancyUsd: number;
  expectancyR: number;
  profitFactor: number;
  breakEvenWinRatePct: number;
  totalExpectedProfitUsd: number;
  endingCapitalUsd: number;
  returnPct: number;
  curve: Array<{ trade: number; equity: number; drawdownPct: number }>;
}

const REGIME_EXTRA_DEPTH: Record<BnfMarketRegime, number> = {
  bull: 0,      // -20% baseline
  neutral: 5,   // -25%
  bear: 10,     // -30%
  panic: 15,    // -35%
};

const VOLATILITY_EXTRA_DEPTH: Record<BnfVolatilityTier, number> = {
  mega_cap: 0,   // Apple / Microsoft / BTC: 20% is already extreme
  standard: 3,   // Typical mid/large caps
  high_vol: 10,  // Small biotech / volatile crypto: wait for 30%+
};

export const BNF_DEFAULT_SECTOR_MAP: Record<string, string> = {
  BTCUSDT: 'Major Store of Value',
  ETHUSDT: 'Layer 1 Smart Contracts',
  SOLUSDT: 'Layer 1 Smart Contracts',
  AVAXUSDT: 'Layer 1 Smart Contracts',
  NEARUSDT: 'Layer 1 Smart Contracts',
  ADAUSDT: 'Layer 1 Smart Contracts',
  BNBUSDT: 'Exchange & Infrastructure',
  LINKUSDT: 'Exchange & Infrastructure',
  XRPUSDT: 'Payments & Legacy',
  DOGEUSDT: 'Payments & Legacy',
  XAUUSDT: 'Commodities & Hedge',
};

function clamp(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return val < min ? min : val > max ? max : val;
}

function resolveEvalIndex(candles: readonly BnfCandle[], mode: BnfEvalMode): number {
  const len = candles.length;
  if (len === 0) return -1;
  if (mode === 'live') return len - 1;
  const last = candles[len - 1];
  if (last && (last.isFinal === true || last.isClosed === true)) return len - 1;
  if (last && (last.isFinal === false || last.isClosed === false)) return Math.max(0, len - 2);
  return len >= 2 ? len - 2 : len - 1;
}

export function resolveBnfEffectiveThreshold(
  baseThresholdPct = 20,
  marketRegime: BnfMarketRegime = 'bull',
  volatilityTier: BnfVolatilityTier = 'mega_cap',
  useRegimeAdjustments = true,
): { base: number; regimeExtra: number; volExtra: number; effectiveNegativePct: number } {
  const base = clamp(Math.abs(Number(baseThresholdPct) || 20), 2, 80);
  const regimeExtra = useRegimeAdjustments ? (REGIME_EXTRA_DEPTH[marketRegime] ?? 0) : 0;
  const volExtra = useRegimeAdjustments ? (VOLATILITY_EXTRA_DEPTH[volatilityTier] ?? 0) : 0;
  const totalDepth = clamp(base + regimeExtra + volExtra, 2, 85);
  return {
    base,
    regimeExtra,
    volExtra,
    effectiveNegativePct: -Number(totalDepth.toFixed(2)),
  };
}

export function computeBnfDeviation(
  candles: readonly BnfCandle[],
  options: BnfDeviationOptions = {},
): BnfDeviationResult {
  const maPeriod = Math.round(clamp(Number(options.maPeriod ?? 25), 5, 200));
  const marketRegime: BnfMarketRegime = (['bull', 'neutral', 'bear', 'panic'].includes(String(options.marketRegime))
    ? options.marketRegime
    : 'bull') as BnfMarketRegime;
  const volatilityTier: BnfVolatilityTier = (['mega_cap', 'standard', 'high_vol'].includes(String(options.volatilityTier))
    ? options.volatilityTier
    : 'mega_cap') as BnfVolatilityTier;
  const useRegimeAdjustments = options.useRegimeAdjustments !== false;
  const minRvol = clamp(Number(options.minRvol ?? 1.5), 0.5, 10);
  const minLowerWickPct = clamp(Number(options.minLowerWickPct ?? 35), 5, 90);
  const steadyBodyMaxPct = clamp(Number(options.steadyBodyMaxPct ?? 35), 5, 80);
  const slBufferPct = clamp(Number(options.slBufferPct ?? 0.5), 0, 10);
  const exitTargetDeviationPct = clamp(Number(options.exitTargetDeviationPct ?? 0), -20, 10);
  const mode: BnfEvalMode = options.mode === 'live' ? 'live' : 'completed';
  const side = options.side === 'SHORT' ? 'SHORT' : 'LONG';

  const thresholdInfo = resolveBnfEffectiveThreshold(
    options.baseThresholdPct ?? 20,
    marketRegime,
    volatilityTier,
    useRegimeAdjustments,
  );

  const evalIdx = resolveEvalIndex(candles, mode);
  if (evalIdx < maPeriod - 1 || !candles[evalIdx]) {
    const fallbackPrice = candles.length > 0 ? Number(candles[candles.length - 1]?.close || 0) : 0;
    return {
      sufficientData: false,
      maPeriod,
      sma: 0,
      price: fallbackPrice,
      evalOpen: fallbackPrice,
      evalHigh: fallbackPrice,
      evalLow: fallbackPrice,
      evalClose: fallbackPrice,
      evalVolume: 0,
      avgVolume: 0,
      deviationPct: 0,
      baseThresholdPct: thresholdInfo.base,
      regimeExtraPct: thresholdInfo.regimeExtra,
      volatilityExtraPct: thresholdInfo.volExtra,
      effectiveThresholdPct: thresholdInfo.effectiveNegativePct,
      distanceToThresholdPct: 0,
      oversoldPassed: false,
      rvol: 0,
      minRvol,
      volumeSpikePassed: false,
      candleRange: 0,
      lowerWick: 0,
      upperWick: 0,
      bodySize: 0,
      lowerWickPct: 0,
      upperWickPct: 0,
      bodyPct: 0,
      closeLocationPct: 0,
      wickRejectionPassed: false,
      steadyAbsorptionPassed: false,
      exhaustionConfirmed: false,
      eodConfirmed: mode === 'completed',
      fired: false,
      stage: 'INSUFFICIENT',
      stageLabel: 'Insufficient Data',
      slPrice: 0,
      slDistancePct: 0,
      targetPrice: 0,
      targetUpsidePct: 0,
      rewardToRisk: 0,
      reason: `Need ${maPeriod} candles for MA(${maPeriod}) deviation`,
    };
  }

  // O(maPeriod) SMA + baseline average volume (excluding signal bar from avgVolume baseline)
  let sumClose = 0;
  let sumVol = 0;
  let volCount = 0;
  const startIdx = evalIdx - maPeriod + 1;
  for (let i = startIdx; i <= evalIdx; i++) {
    const c = candles[i];
    sumClose += Number(c.close || 0);
    if (i < evalIdx && Number.isFinite(c.volume) && Number(c.volume) > 0) {
      sumVol += Number(c.volume);
      volCount++;
    }
  }

  const sma = sumClose / maPeriod;
  const bar = candles[evalIdx];
  const open = Number(bar.open || bar.close || 0);
  const high = Number(bar.high || Math.max(open, bar.close || 0));
  const low = Number(bar.low || Math.min(open, bar.close || 0));
  const close = Number(bar.close || 0);
  const volume = Number(bar.volume || 0);
  const avgVolume = volCount > 0 ? sumVol / volCount : (volume > 0 ? volume : 1);
  const rvol = avgVolume > 0 ? volume / avgVolume : 1;

  const deviationPct = sma > 0 ? ((close - sma) / sma) * 100 : 0;
  const candleRange = Math.max(0, high - low);
  const lowerWick = Math.max(0, Math.min(open, close) - low);
  const upperWick = Math.max(0, high - Math.max(open, close));
  const bodySize = Math.abs(close - open);
  const lowerWickPct = candleRange > 0 ? (lowerWick / candleRange) * 100 : 0;
  const upperWickPct = candleRange > 0 ? (upperWick / candleRange) * 100 : 0;
  const bodyPct = candleRange > 0 ? (bodySize / candleRange) * 100 : 100;
  const closeLocationPct = candleRange > 0 ? ((close - low) / candleRange) * 100 : 50;

  // Oversold (LONG) or overbought mirror (SHORT)
  const effectiveThr = side === 'SHORT'
    ? Math.abs(thresholdInfo.effectiveNegativePct)
    : thresholdInfo.effectiveNegativePct;
  const oversoldPassed = side === 'SHORT'
    ? deviationPct >= effectiveThr
    : deviationPct <= effectiveThr;
  const distanceToThresholdPct = side === 'SHORT'
    ? effectiveThr - deviationPct
    : deviationPct - effectiveThr;

  // Step 2: Selling exhaustion confirmation (volume spike + long lower wick OR steady absorption)
  const volumeSpikePassed = rvol >= minRvol;
  const prevBar = evalIdx > 0 ? candles[evalIdx - 1] : null;
  const wickRejectionPassed = side === 'SHORT'
    ? upperWickPct >= minLowerWickPct
    : lowerWickPct >= minLowerWickPct;

  // Holding steady while volume rises: small body near upper half OR close holds above prior bar's low/close
  const heldSteady = side === 'SHORT'
    ? (bodyPct <= steadyBodyMaxPct && closeLocationPct <= 55) || (prevBar ? close <= prevBar.high : false)
    : (bodyPct <= steadyBodyMaxPct && closeLocationPct >= 45) || (prevBar ? (close >= prevBar.close * 0.995 && low >= prevBar.low * 0.985) : false);
  const steadyAbsorptionPassed = volumeSpikePassed && heldSteady;
  const exhaustionConfirmed = volumeSpikePassed && (wickRejectionPassed || steadyAbsorptionPassed);
  const eodConfirmed = mode === 'completed' || bar.isFinal === true || bar.isClosed === true;

  // Step 3: Strict stop-loss just below signal candle lower wick tip (or above upper wick for SHORT)
  const slPrice = side === 'SHORT'
    ? high * (1 + slBufferPct / 100)
    : low * (1 - slBufferPct / 100);
  const slDistancePct = close > 0 ? Math.max(0.05, (Math.abs(close - slPrice) / close) * 100) : 0;

  // Step 4: Target near MA (0% deviation by default)
  const targetPrice = sma * (1 + (side === 'SHORT' ? -exitTargetDeviationPct : exitTargetDeviationPct) / 100);
  const targetUpsidePct = close > 0
    ? ((side === 'SHORT' ? close - targetPrice : targetPrice - close) / close) * 100
    : 0;
  const rewardToRisk = slDistancePct > 0 ? Math.max(0, targetUpsidePct / slDistancePct) : 0;

  const fired = oversoldPassed && exhaustionConfirmed;

  let stage: BnfDeviationResult['stage'] = 'EXTENDED';
  let stageLabel = 'Normal Range';
  if (fired) {
    stage = 'EXHAUSTION_READY';
    stageLabel = 'Exhaustion Confirmed';
  } else if (oversoldPassed) {
    stage = 'OVERSOLD_WAIT';
    stageLabel = 'Oversold · Wait Absorption';
  } else if (side === 'LONG' && deviationPct <= effectiveThr * 0.65) {
    stage = 'APPROACHING';
    stageLabel = 'Approaching Zone';
  } else if (side === 'SHORT' && deviationPct >= effectiveThr * 0.65) {
    stage = 'APPROACHING';
    stageLabel = 'Approaching Zone';
  }

  let reason: string;
  if (fired) {
    const absType = wickRejectionPassed ? `wick ${lowerWickPct.toFixed(0)}%` : 'steady hold';
    reason = `MA(${maPeriod}) dev ${deviationPct.toFixed(2)}% <= ${effectiveThr.toFixed(1)}% · RVOL ${rvol.toFixed(2)}x · ${absType}`;
  } else if (oversoldPassed) {
    const missing = !volumeSpikePassed
      ? `RVOL ${rvol.toFixed(2)}x < ${minRvol.toFixed(2)}x`
      : `Wick ${lowerWickPct.toFixed(0)}% < ${minLowerWickPct.toFixed(0)}%`;
    reason = `Oversold (${deviationPct.toFixed(2)}%) — awaiting exhaustion (${missing})`;
  } else {
    reason = `MA(${maPeriod}) dev ${deviationPct.toFixed(2)}% vs ${effectiveThr.toFixed(1)}% target`;
  }

  return {
    sufficientData: true,
    maPeriod,
    sma: Number(sma.toFixed(6)),
    price: Number(close.toFixed(6)),
    evalOpen: Number(open.toFixed(6)),
    evalHigh: Number(high.toFixed(6)),
    evalLow: Number(low.toFixed(6)),
    evalClose: Number(close.toFixed(6)),
    evalVolume: Number(volume.toFixed(2)),
    avgVolume: Number(avgVolume.toFixed(2)),
    deviationPct: Number(deviationPct.toFixed(2)),
    baseThresholdPct: thresholdInfo.base,
    regimeExtraPct: thresholdInfo.regimeExtra,
    volatilityExtraPct: thresholdInfo.volExtra,
    effectiveThresholdPct: Number(effectiveThr.toFixed(2)),
    distanceToThresholdPct: Number(distanceToThresholdPct.toFixed(2)),
    oversoldPassed,
    rvol: Number(rvol.toFixed(2)),
    minRvol,
    volumeSpikePassed,
    candleRange: Number(candleRange.toFixed(6)),
    lowerWick: Number(lowerWick.toFixed(6)),
    upperWick: Number(upperWick.toFixed(6)),
    bodySize: Number(bodySize.toFixed(6)),
    lowerWickPct: Number(lowerWickPct.toFixed(1)),
    upperWickPct: Number(upperWickPct.toFixed(1)),
    bodyPct: Number(bodyPct.toFixed(1)),
    closeLocationPct: Number(closeLocationPct.toFixed(1)),
    wickRejectionPassed,
    steadyAbsorptionPassed,
    exhaustionConfirmed,
    eodConfirmed,
    fired,
    stage,
    stageLabel,
    slPrice: Number(slPrice.toFixed(6)),
    slDistancePct: Number(slDistancePct.toFixed(2)),
    targetPrice: Number(targetPrice.toFixed(6)),
    targetUpsidePct: Number(targetUpsidePct.toFixed(2)),
    rewardToRisk: Number(rewardToRisk.toFixed(2)),
    reason,
  };
}

export function computeBnfMaExit(
  candles: readonly BnfCandle[],
  side: 'LONG' | 'SHORT' = 'LONG',
  options: {
    maPeriod?: number;
    targetDeviationPct?: number; // e.g. -1.0 means trigger when within 1% below MA
    earlyStallBandPct?: number; // if within this % of MA and momentum stalls, exit early
    mode?: BnfEvalMode;
  } = {},
): BnfExitResult {
  const maPeriod = Math.round(clamp(Number(options.maPeriod ?? 25), 5, 200));
  const targetDeviationPct = clamp(Number(options.targetDeviationPct ?? -1.0), -15, 10);
  const earlyStallBandPct = clamp(Number(options.earlyStallBandPct ?? 3.5), 0.5, 15);
  const mode: BnfEvalMode = options.mode === 'live' ? 'live' : 'completed';

  const evalIdx = resolveEvalIndex(candles, mode);
  if (evalIdx < maPeriod - 1 || !candles[evalIdx]) {
    const px = candles.length > 0 ? Number(candles[candles.length - 1]?.close || 0) : 0;
    return {
      sufficientData: false,
      sma: 0,
      price: px,
      deviationPct: 0,
      targetDeviationPct,
      distanceToMaPct: 0,
      momentumSlopePct: 0,
      momentumState: 'NEUTRAL',
      shouldExit: false,
      exitAction: 'HOLD',
      reason: `Need ${maPeriod} candles for MA(${maPeriod}) reversion exit`,
    };
  }

  let sum = 0;
  for (let i = evalIdx - maPeriod + 1; i <= evalIdx; i++) {
    sum += Number(candles[i].close || 0);
  }
  const sma = sum / maPeriod;
  const price = Number(candles[evalIdx].close || 0);
  const deviationPct = sma > 0 ? ((price - sma) / sma) * 100 : 0;

  // 3-bar momentum slope to judge whether bounce is surging or losing steam near MA
  const refIdx = Math.max(0, evalIdx - 3);
  const refClose = Number(candles[refIdx].close || price);
  const momentumSlopePct = refClose > 0 ? ((price - refClose) / refClose) * 100 : 0;

  const isLong = side !== 'SHORT';
  const momentumState: BnfExitResult['momentumState'] = isLong
    ? (momentumSlopePct >= 1.8 ? 'STRONG_UP' : momentumSlopePct <= 0.15 ? 'STALLING' : 'NEUTRAL')
    : (momentumSlopePct <= -1.8 ? 'STRONG_UP' : momentumSlopePct >= -0.15 ? 'STALLING' : 'NEUTRAL');

  const hitMaTarget = isLong
    ? deviationPct >= targetDeviationPct
    : deviationPct <= -targetDeviationPct;

  const nearMa = isLong
    ? deviationPct >= -earlyStallBandPct && deviationPct < targetDeviationPct
    : deviationPct <= earlyStallBandPct && deviationPct > -targetDeviationPct;

  if (hitMaTarget) {
    return {
      sufficientData: true,
      sma: Number(sma.toFixed(6)),
      price: Number(price.toFixed(6)),
      deviationPct: Number(deviationPct.toFixed(2)),
      targetDeviationPct,
      distanceToMaPct: Number(Math.abs(deviationPct).toFixed(2)),
      momentumSlopePct: Number(momentumSlopePct.toFixed(2)),
      momentumState,
      shouldExit: true,
      exitAction: momentumState === 'STRONG_UP' ? 'HOLD_MOMENTUM' : 'EXIT_AT_MA',
      reason: momentumState === 'STRONG_UP'
        ? `At MA(${maPeriod}) (${deviationPct.toFixed(2)}%) with strong momentum (+${momentumSlopePct.toFixed(2)}%) — tighten stop & trail briefly`
        : `Reverted to MA(${maPeriod}) (${deviationPct.toFixed(2)}% >= ${targetDeviationPct}%) — take profits`,
    };
  }

  if (nearMa && momentumState === 'STALLING') {
    return {
      sufficientData: true,
      sma: Number(sma.toFixed(6)),
      price: Number(price.toFixed(6)),
      deviationPct: Number(deviationPct.toFixed(2)),
      targetDeviationPct,
      distanceToMaPct: Number(Math.abs(deviationPct).toFixed(2)),
      momentumSlopePct: Number(momentumSlopePct.toFixed(2)),
      momentumState,
      shouldExit: true,
      exitAction: 'EXIT_EARLY_STALL',
      reason: `Bounce stalling ${Math.abs(deviationPct).toFixed(2)}% from MA(${maPeriod}) (3b slope ${momentumSlopePct.toFixed(2)}%) — exit slightly early`,
    };
  }

  return {
    sufficientData: true,
    sma: Number(sma.toFixed(6)),
    price: Number(price.toFixed(6)),
    deviationPct: Number(deviationPct.toFixed(2)),
    targetDeviationPct,
    distanceToMaPct: Number(Math.abs(deviationPct).toFixed(2)),
    momentumSlopePct: Number(momentumSlopePct.toFixed(2)),
    momentumState,
    shouldExit: false,
    exitAction: 'HOLD',
    reason: `Holding toward MA(${maPeriod}): ${deviationPct.toFixed(2)}% vs ${targetDeviationPct}% exit`,
  };
}

/**
 * Exact backward position sizing from maximum dollar risk & stop-loss distance.
 * Example: $100,000 capital, 1% risk ($1,000), 8% SL distance -> $12,500 notional.
 */
export function computeBnfPositionSize(
  accountCapital: number,
  riskPct: number,
  entryPrice: number,
  stopLossPrice: number,
  targetPrice?: number | null,
): BnfPositionSizeResult {
  const cap = Math.max(0, Number(accountCapital) || 0);
  const rPct = clamp(Number(riskPct) || 1, 0.05, 25);
  const entry = Math.max(0, Number(entryPrice) || 0);
  const sl = Math.max(0, Number(stopLossPrice) || 0);
  const maxRiskDollars = cap * (rPct / 100);

  if (cap <= 0 || entry <= 0 || sl <= 0 || entry === sl) {
    return {
      accountCapital: cap,
      riskPct: rPct,
      maxRiskDollars: Number(maxRiskDollars.toFixed(2)),
      entryPrice: entry,
      stopLossPrice: sl,
      stopDistancePct: 0,
      positionNotional: 0,
      quantity: 0,
      exposurePct: 0,
      targetPrice: targetPrice ?? null,
      projectedProfitDollars: null,
      rewardToRisk: null,
      valid: false,
    };
  }

  const stopDistRatio = Math.abs(entry - sl) / entry;
  const stopDistancePct = stopDistRatio * 100;
  const positionNotional = maxRiskDollars / stopDistRatio;
  const quantity = positionNotional / entry;
  const exposurePct = cap > 0 ? (positionNotional / cap) * 100 : 0;

  let projectedProfitDollars: number | null = null;
  let rewardToRisk: number | null = null;
  if (targetPrice && Number.isFinite(targetPrice) && targetPrice > 0) {
    const isLong = entry > sl;
    const rewardRatio = isLong
      ? Math.max(0, (targetPrice - entry) / entry)
      : Math.max(0, (entry - targetPrice) / entry);
    projectedProfitDollars = positionNotional * rewardRatio;
    rewardToRisk = stopDistRatio > 0 ? rewardRatio / stopDistRatio : 0;
  }

  return {
    accountCapital: cap,
    riskPct: rPct,
    maxRiskDollars: Number(maxRiskDollars.toFixed(2)),
    entryPrice: entry,
    stopLossPrice: sl,
    stopDistancePct: Number(stopDistancePct.toFixed(2)),
    positionNotional: Number(positionNotional.toFixed(2)),
    quantity: Number(quantity.toFixed(quantity >= 1 ? 4 : 6)),
    exposurePct: Number(exposurePct.toFixed(2)),
    targetPrice: targetPrice && targetPrice > 0 ? Number(targetPrice.toFixed(6)) : null,
    projectedProfitDollars: projectedProfitDollars !== null ? Number(projectedProfitDollars.toFixed(2)) : null,
    rewardToRisk: rewardToRisk !== null ? Number(rewardToRisk.toFixed(2)) : null,
    valid: true,
  };
}

/**
 * Bonus Strategy: Sector Laggards (Sympathy Moves).
 * Groups correlated peers, detects surging sector leaders, and flags lagging
 * peers that have not yet caught up.
 */
export function computeSectorLaggards(
  items: readonly BnfSectorPeerInput[],
  options: { leaderSurgePct?: number; maxLaggardPct?: number } = {},
): BnfSectorGroup[] {
  const leaderSurgePct = Math.max(0.5, Number(options.leaderSurgePct ?? 2.0));
  const maxLaggardPct = Number(options.maxLaggardPct ?? (leaderSurgePct * 0.45));

  const bySector = new Map<string, BnfSectorPeerInput[]>();
  for (const item of items) {
    if (!item || !item.symbol) continue;
    const sector = item.sector || BNF_DEFAULT_SECTOR_MAP[item.symbol] || 'Other';
    if (!bySector.has(sector)) bySector.set(sector, []);
    bySector.get(sector)!.push(item);
  }

  const groups: BnfSectorGroup[] = [];
  for (const [sector, members] of bySector.entries()) {
    if (members.length < 2) continue;
    const sorted = [...members].sort((a, b) => b.changePct - a.changePct);
    const leader = sorted[0];
    const avgChange = members.reduce((acc, m) => acc + m.changePct, 0) / members.length;
    const leaderSurgeActive = leader.changePct >= leaderSurgePct;
    const spreadPct = leader.changePct - sorted[sorted.length - 1].changePct;

    const peers = sorted.map((m) => {
      const gapToLeaderPct = Number((leader.changePct - m.changePct).toFixed(2));
      const isLaggard = leaderSurgeActive && m.symbol !== leader.symbol && m.changePct <= maxLaggardPct && gapToLeaderPct >= leaderSurgePct * 0.5;
      // Clean sympathy score strictly proportional to gap + oversold cushion
      const rawScore = gapToLeaderPct * 14 + (m.deviationPct && m.deviationPct < 0 ? Math.min(30, Math.abs(m.deviationPct)) : 0);
      const sympathyScore = Math.round(clamp(rawScore, 0, 100));
      return {
        ...m,
        gapToLeaderPct,
        sympathyScore,
        isLaggard,
      };
    });

    groups.push({
      sector,
      leader,
      leaderSurgeActive,
      avgChangePct: Number(avgChange.toFixed(2)),
      spreadPct: Number(spreadPct.toFixed(2)),
      laggards: peers.filter((p) => p.isLaggard),
      peers,
    });
  }

  return groups.sort((a, b) => b.spreadPct - a.spreadPct);
}

/**
 * Asymmetric payoff expectancy & compounding curve calculator.
 * Default matches the exact BNF example: $1,000 loss vs $1,600 win at 50% win rate.
 */
export function computePayoffExpectancy(
  startingCapital: number,
  winRatePct: number,
  avgLossUsd: number,
  avgWinUsd: number,
  numTrades = 100,
): BnfPayoffExpectancyResult {
  const cap = Math.max(100, Number(startingCapital) || 100000);
  const p = clamp(Number(winRatePct) / 100, 0.01, 0.99);
  const loss = Math.max(1, Math.abs(Number(avgLossUsd) || 1000));
  const win = Math.max(1, Math.abs(Number(avgWinUsd) || 1600));
  const trades = Math.round(clamp(Number(numTrades) || 100, 5, 500));

  const payoffRatio = win / loss;
  const expectancyUsd = p * win - (1 - p) * loss;
  const expectancyR = expectancyUsd / loss;
  const profitFactor = (p * win) / ((1 - p) * loss);
  const breakEvenWinRatePct = (1 / (1 + payoffRatio)) * 100;

  const curve: BnfPayoffExpectancyResult['curve'] = [];
  let equity = cap;
  let peak = cap;
  for (let i = 0; i <= trades; i++) {
    if (i > 0) {
      equity += expectancyUsd;
    }
    if (equity > peak) peak = equity;
    const dd = peak > 0 ? ((peak - equity) / peak) * 100 : 0;
    if (i === 0 || i === trades || i % Math.max(1, Math.floor(trades / 25)) === 0) {
      curve.push({
        trade: i,
        equity: Number(equity.toFixed(0)),
        drawdownPct: Number(dd.toFixed(2)),
      });
    }
  }

  const totalExpectedProfitUsd = expectancyUsd * trades;
  const endingCapitalUsd = cap + totalExpectedProfitUsd;
  const returnPct = (totalExpectedProfitUsd / cap) * 100;

  return {
    winRatePct: Number((p * 100).toFixed(1)),
    avgLossUsd: Number(loss.toFixed(2)),
    avgWinUsd: Number(win.toFixed(2)),
    payoffRatio: Number(payoffRatio.toFixed(2)),
    expectancyUsd: Number(expectancyUsd.toFixed(2)),
    expectancyR: Number(expectancyR.toFixed(3)),
    profitFactor: Number(profitFactor.toFixed(2)),
    breakEvenWinRatePct: Number(breakEvenWinRatePct.toFixed(1)),
    totalExpectedProfitUsd: Number(totalExpectedProfitUsd.toFixed(2)),
    endingCapitalUsd: Number(endingCapitalUsd.toFixed(2)),
    returnPct: Number(returnPct.toFixed(2)),
    curve,
  };
}
