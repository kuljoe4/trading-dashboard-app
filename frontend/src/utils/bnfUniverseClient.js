/**
 * Pure client-side BNF universe screener fallback.
 * Ensures the BNF Mean-Reversion Desk works seamlessly even when connected to
 * a standalone frontend or external backend that does not expose /api/bnf/scan.
 */

const REGIME_EXTRA_DEPTH = {
  bull: 0,
  neutral: 5,
  bear: 10,
  panic: 15,
};

const VOLATILITY_EXTRA_DEPTH = {
  mega_cap: 0,
  standard: 3,
  high_vol: 10,
};

const BNF_UNIVERSE_PROFILES = [
  { symbol: 'NVDA', name: 'NVIDIA Corp.', market: 'US Equity', sector: 'Semiconductors', volatilityTier: 'standard', basePrice: 138.4, volume24h: 4120000000, scenario: 'sector_leader', targetDevPct: 9.8, dayChangePct: 6.4, finalRvol: 2.1, finalLowerWickRatio: 0.14 },
  { symbol: 'AMD', name: 'Advanced Micro Devices', market: 'US Equity', sector: 'Semiconductors', volatilityTier: 'standard', basePrice: 124.2, volume24h: 1840000000, scenario: 'sector_laggard', targetDevPct: -21.8, dayChangePct: 0.4, finalRvol: 1.9, finalLowerWickRatio: 0.56 },
  { symbol: 'MU', name: 'Micron Technology', market: 'US Equity', sector: 'Semiconductors', volatilityTier: 'standard', basePrice: 91.5, volume24h: 980000000, scenario: 'sector_laggard', targetDevPct: -14.2, dayChangePct: 0.7, finalRvol: 1.4, finalLowerWickRatio: 0.31 },
  { symbol: 'INTC', name: 'Intel Corp.', market: 'US Equity', sector: 'Semiconductors', volatilityTier: 'standard', basePrice: 20.1, volume24h: 760000000, scenario: 'oversold_wait', targetDevPct: -24.6, dayChangePct: -1.8, finalRvol: 1.15, finalLowerWickRatio: 0.22 },
  { symbol: 'AAPL', name: 'Apple Inc.', market: 'US Equity', sector: 'Mega-Cap Tech', volatilityTier: 'mega_cap', basePrice: 212.5, volume24h: 3450000000, scenario: 'approaching', targetDevPct: -14.8, dayChangePct: -0.9, finalRvol: 1.25, finalLowerWickRatio: 0.38 },
  { symbol: 'MSFT', name: 'Microsoft Corp.', market: 'US Equity', sector: 'Mega-Cap Tech', volatilityTier: 'mega_cap', basePrice: 382.0, volume24h: 2980000000, scenario: 'oversold_wick', targetDevPct: -20.6, dayChangePct: 1.1, finalRvol: 2.35, finalLowerWickRatio: 0.62 },
  { symbol: 'GOOGL', name: 'Alphabet Inc.', market: 'US Equity', sector: 'Mega-Cap Tech', volatilityTier: 'mega_cap', basePrice: 171.8, volume24h: 1920000000, scenario: 'reverted_near_ma', targetDevPct: -1.4, dayChangePct: 2.6, finalRvol: 1.3, finalLowerWickRatio: 0.18 },
  { symbol: 'MSTR', name: 'MicroStrategy Inc.', market: 'US Equity', sector: 'Crypto-Equities', volatilityTier: 'high_vol', basePrice: 242.0, volume24h: 2140000000, scenario: 'deep_panic_wick', targetDevPct: -34.2, dayChangePct: -2.4, finalRvol: 3.1, finalLowerWickRatio: 0.66 },
  { symbol: 'COIN', name: 'Coinbase Global', market: 'US Equity', sector: 'Crypto-Equities', volatilityTier: 'high_vol', basePrice: 198.4, volume24h: 1260000000, scenario: 'sector_leader', targetDevPct: -8.5, dayChangePct: 5.2, finalRvol: 1.85, finalLowerWickRatio: 0.25 },
  { symbol: 'MARA', name: 'MARA Holdings', market: 'US Equity', sector: 'Crypto-Equities', volatilityTier: 'high_vol', basePrice: 14.3, volume24h: 640000000, scenario: 'sector_laggard', targetDevPct: -31.5, dayChangePct: 0.2, finalRvol: 2.4, finalLowerWickRatio: 0.49 },
  { symbol: 'SOLUSDT', name: 'Solana Perp', market: 'Crypto Futures', sector: 'Layer 1 Crypto', volatilityTier: 'standard', basePrice: 152.4, volume24h: 450000000, scenario: 'sector_leader', targetDevPct: 4.8, dayChangePct: 5.9, finalRvol: 1.9, finalLowerWickRatio: 0.2 },
  { symbol: 'AVAXUSDT', name: 'Avalanche Perp', market: 'Crypto Futures', sector: 'Layer 1 Crypto', volatilityTier: 'standard', basePrice: 28.9, volume24h: 140000000, scenario: 'oversold_wick', targetDevPct: -26.4, dayChangePct: -0.6, finalRvol: 2.55, finalLowerWickRatio: 0.59 },
  { symbol: 'NEARUSDT', name: 'NEAR Protocol Perp', market: 'Crypto Futures', sector: 'Layer 1 Crypto', volatilityTier: 'high_vol', basePrice: 5.12, volume24h: 88000000, scenario: 'sector_laggard', targetDevPct: -23.1, dayChangePct: 0.3, finalRvol: 1.72, finalLowerWickRatio: 0.44 },
  { symbol: 'ADAUSDT', name: 'Cardano Perp', market: 'Crypto Futures', sector: 'Layer 1 Crypto', volatilityTier: 'standard', basePrice: 0.385, volume24h: 120000000, scenario: 'oversold_wait', targetDevPct: -22.2, dayChangePct: -3.1, finalRvol: 1.1, finalLowerWickRatio: 0.19 },
  { symbol: 'ETHUSDT', name: 'Ethereum Perp', market: 'Crypto Futures', sector: 'Layer 1 Crypto', volatilityTier: 'mega_cap', basePrice: 3480.0, volume24h: 820000000, scenario: 'approaching', targetDevPct: -15.6, dayChangePct: 1.1, finalRvol: 1.35, finalLowerWickRatio: 0.28 },
  { symbol: 'JPM', name: 'JPMorgan Chase', market: 'US Equity', sector: 'Banks & Financials', volatilityTier: 'mega_cap', basePrice: 248.6, volume24h: 1410000000, scenario: 'sector_leader', targetDevPct: 6.1, dayChangePct: 4.5, finalRvol: 1.75, finalLowerWickRatio: 0.15 },
  { symbol: 'BAC', name: 'Bank of America', market: 'US Equity', sector: 'Banks & Financials', volatilityTier: 'mega_cap', basePrice: 43.2, volume24h: 890000000, scenario: 'sector_laggard', targetDevPct: -6.4, dayChangePct: 0.5, finalRvol: 1.2, finalLowerWickRatio: 0.24 },
  { symbol: '8306.T', name: 'Mitsubishi UFJ Financial', market: 'JP Equity', sector: 'Banks & Financials', volatilityTier: 'standard', basePrice: 1620, volume24h: 720000000, scenario: 'oversold_steady', targetDevPct: -22.9, dayChangePct: 0.3, finalRvol: 2.2, finalLowerWickRatio: 0.29 },
  { symbol: 'MRNA', name: 'Moderna Inc.', market: 'US Equity', sector: 'Biotech', volatilityTier: 'high_vol', basePrice: 41.8, volume24h: 530000000, scenario: 'deep_panic_wick', targetDevPct: -36.8, dayChangePct: -1.1, finalRvol: 2.85, finalLowerWickRatio: 0.61 },
  { symbol: 'BNTX', name: 'BioNTech SE', market: 'US Equity', sector: 'Biotech', volatilityTier: 'high_vol', basePrice: 108.4, volume24h: 310000000, scenario: 'oversold_wait', targetDevPct: -28.4, dayChangePct: -2.2, finalRvol: 1.05, finalLowerWickRatio: 0.17 },
  { symbol: 'REGN', name: 'Regeneron Pharma', market: 'US Equity', sector: 'Biotech', volatilityTier: 'standard', basePrice: 742.0, volume24h: 490000000, scenario: 'normal', targetDevPct: -4.2, dayChangePct: 1.8, finalRvol: 1.1, finalLowerWickRatio: 0.22 },
];

function clamp(val, min, max) {
  if (!Number.isFinite(val)) return min;
  return val < min ? min : val > max ? max : val;
}

function hashSeed(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function buildCandles(profile, maPeriod, timeframe, nowMs) {
  const count = Math.max(45, maPeriod + 20);
  const stepMs = timeframe === '4h' ? 4 * 3600_000 : timeframe === '1h' ? 3600_000 : 86400_000;
  const endAligned = Math.floor(nowMs / stepMs) * stepMs;
  const anchorClose = profile.basePrice;
  const tfScale = timeframe === '1h' ? 0.52 : timeframe === '4h' ? 0.78 : 1.0;
  const devRatio = (profile.targetDevPct * tfScale) / 100;
  const baselineSmaTarget = anchorClose / Math.max(0.25, 1 + devRatio);

  let seed = hashSeed(`${profile.symbol}:${timeframe}`);
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  const candles = [];
  const baseVol = 1_000_000 + (hashSeed(profile.symbol) % 3_000_000);
  let prevClose = baselineSmaTarget * 1.08;

  for (let i = 0; i < count; i++) {
    const time = endAligned - (count - 1 - i) * stepMs;
    const isFinalBar = i === count - 1;
    const isSignalBar = i === count - 2;
    const barsFromEnd = count - 1 - i;

    let close;
    let open;
    let high;
    let low;
    let volume;

    if (barsFromEnd > 10) {
      const meanLevel = devRatio < 0 ? baselineSmaTarget * 1.08 : baselineSmaTarget * 0.96;
      close = meanLevel * (1 + (rand() - 0.5) * 0.025);
      open = i === 0 ? close * (1 + (rand() - 0.5) * 0.015) : prevClose;
      high = Math.max(open, close) * (1 + rand() * 0.012);
      low = Math.min(open, close) * (1 - rand() * 0.012);
      volume = Math.round(baseVol * (0.75 + rand() * 0.5));
    } else if (!isSignalBar && !isFinalBar) {
      const progress = (10 - barsFromEnd) / 9;
      const eased = progress * progress;
      const startLevel = devRatio < 0 ? baselineSmaTarget * 1.06 : baselineSmaTarget * 0.96;
      const targetLevel = anchorClose * (devRatio < 0 ? 1.02 : 0.98);
      close = startLevel + (targetLevel - startLevel) * eased * (1 + (rand() - 0.5) * 0.018);
      open = prevClose;
      high = Math.max(open, close) * (1 + rand() * 0.014);
      low = Math.min(open, close) * (1 - rand() * 0.018);
      volume = Math.round(baseVol * (devRatio < -0.15 ? 1 + eased * 0.65 : 1 + eased * 0.25) * (0.85 + rand() * 0.35));
    } else if (isSignalBar) {
      close = anchorClose;
      if (profile.scenario === 'oversold_steady') {
        open = close * 0.996;
        high = close * 1.012;
        low = close * 0.982;
      } else {
        const wickRatio = profile.finalLowerWickRatio;
        const totalRange = close * (devRatio < -0.18 ? 0.085 : 0.045);
        const lowerWickLen = totalRange * wickRatio;
        const bodyLen = totalRange * Math.max(0.12, Math.min(0.45, (1 - wickRatio) * 0.72));
        const upperWickLen = Math.max(totalRange * 0.05, totalRange - lowerWickLen - bodyLen);
        low = Math.max(close * 0.5, close - lowerWickLen);
        open = profile.dayChangePct >= 0 ? close - bodyLen * 0.35 : close + bodyLen * 0.65;
        high = Math.max(open, close) + upperWickLen;
      }
      volume = Math.round(baseVol * profile.finalRvol);
    } else {
      open = prevClose;
      close = anchorClose * (1 + (profile.dayChangePct >= 0 ? 0.004 : -0.003));
      high = Math.max(open, close) * 1.006;
      low = Math.min(open, close) * 0.994;
      volume = Math.round(baseVol * 0.65);
    }

    const dec = anchorClose < 2 ? 5 : anchorClose < 20 ? 3 : 2;
    candles.push({
      time,
      open: Number(open.toFixed(dec)),
      high: Number(high.toFixed(dec)),
      low: Number(low.toFixed(dec)),
      close: Number(close.toFixed(dec)),
      volume,
      isFinal: !isFinalBar,
      isClosed: !isFinalBar,
    });
    prevClose = close;
  }

  return candles;
}

function evaluateCandidate(profile, opts, nowMs) {
  const { maPeriod, baseThresholdPct, marketRegime, volOverride, useRegimeAdjustments, minRvol, minLowerWickPct, slBufferPct, exitTargetDevPct, timeframe } = opts;
  const candles = buildCandles(profile, maPeriod, timeframe, nowMs);
  const evalIdx = candles.length - 2;
  const evalBar = candles[evalIdx];
  const volTier = volOverride === 'auto' ? profile.volatilityTier : volOverride;

  let closeSum = 0;
  for (let i = evalIdx - maPeriod + 1; i <= evalIdx; i++) closeSum += candles[i].close;
  const sma = closeSum / maPeriod;

  let volSum = 0;
  let volCnt = 0;
  for (let i = Math.max(0, evalIdx - maPeriod); i < evalIdx; i++) {
    volSum += candles[i].volume;
    volCnt += 1;
  }
  const avgVolume = volCnt > 0 ? volSum / volCnt : evalBar.volume;

  const close = evalBar.close;
  const deviationPct = sma > 0 ? ((close - sma) / sma) * 100 : 0;
  const regimeExtra = useRegimeAdjustments ? (REGIME_EXTRA_DEPTH[marketRegime] ?? 0) : 0;
  const volExtra = useRegimeAdjustments ? (VOLATILITY_EXTRA_DEPTH[volTier] ?? 0) : 0;
  const effectiveThresholdPct = -clamp(baseThresholdPct + regimeExtra + volExtra, 2, 85);
  const oversoldPassed = deviationPct <= effectiveThresholdPct;

  const rvol = avgVolume > 0 ? evalBar.volume / avgVolume : 1;
  const volumeSpikePassed = rvol >= minRvol;

  const candleRange = Math.max(1e-9, evalBar.high - evalBar.low);
  const lowerWick = Math.max(0, Math.min(evalBar.open, evalBar.close) - evalBar.low);
  const bodySize = Math.abs(evalBar.close - evalBar.open);
  const lowerWickPct = (lowerWick / candleRange) * 100;
  const bodyPct = (bodySize / candleRange) * 100;
  const closeLocationPct = ((evalBar.close - evalBar.low) / candleRange) * 100;
  const wickRejectionPassed = lowerWickPct >= minLowerWickPct;
  const steadyAbsorptionPassed = bodyPct <= 35 && closeLocationPct >= 45;
  const exhaustionConfirmed = volumeSpikePassed && (wickRejectionPassed || steadyAbsorptionPassed);
  const fired = oversoldPassed && exhaustionConfirmed;

  const slPrice = evalBar.low * (1 - slBufferPct / 100);
  const slDistancePct = close > 0 ? ((close - slPrice) / close) * 100 : 0;
  const targetPrice = sma * (1 + exitTargetDevPct / 100);
  const targetUpsidePct = close > 0 ? ((targetPrice - close) / close) * 100 : 0;
  const rewardToRisk = slDistancePct > 0 ? Math.max(0, targetUpsidePct / slDistancePct) : 0;

  let stage = 'EXTENDED';
  let stageLabel = 'Normal Range';
  if (fired) {
    stage = 'EXHAUSTION_READY';
    stageLabel = 'Exhaustion Ready';
  } else if (oversoldPassed) {
    stage = 'OVERSOLD_WAIT';
    stageLabel = 'Oversold · Wait Absorption';
  } else if (deviationPct <= effectiveThresholdPct * 0.65) {
    stage = 'APPROACHING';
    stageLabel = 'Approaching Zone';
  }

  return {
    symbol: profile.symbol,
    name: profile.name,
    market: profile.market,
    sector: profile.sector,
    volatilityTier: volTier,
    assetDefaultVolatilityTier: profile.volatilityTier,
    volume24h: profile.volume24h,
    dayChangePct: profile.dayChangePct,
    sufficientData: true,
    maPeriod,
    sma: Number(sma.toFixed(6)),
    price: Number(close.toFixed(6)),
    evalOpen: evalBar.open,
    evalHigh: evalBar.high,
    evalLow: evalBar.low,
    evalClose: evalBar.close,
    evalVolume: evalBar.volume,
    avgVolume: Number(avgVolume.toFixed(2)),
    deviationPct: Number(deviationPct.toFixed(2)),
    baseThresholdPct,
    regimeExtraPct: regimeExtra,
    volatilityExtraPct: volExtra,
    effectiveThresholdPct: Number(effectiveThresholdPct.toFixed(2)),
    oversoldPassed,
    rvol: Number(rvol.toFixed(2)),
    minRvol,
    volumeSpikePassed,
    lowerWickPct: Number(lowerWickPct.toFixed(1)),
    bodyPct: Number(bodyPct.toFixed(1)),
    closeLocationPct: Number(closeLocationPct.toFixed(1)),
    wickRejectionPassed,
    steadyAbsorptionPassed,
    exhaustionConfirmed,
    eodConfirmed: true,
    fired,
    stage,
    stageLabel,
    slPrice: Number(slPrice.toFixed(6)),
    slDistancePct: Number(slDistancePct.toFixed(2)),
    targetPrice: Number(targetPrice.toFixed(6)),
    targetUpsidePct: Number(targetUpsidePct.toFixed(2)),
    rewardToRisk: Number(rewardToRisk.toFixed(2)),
    recentCandles: candles.slice(-30),
  };
}

export function runBnfClientUniverseScan(query = {}) {
  const maPeriod = Math.max(5, Math.min(200, Number(query.maPeriod) || 25));
  const baseThresholdPct = Math.max(2, Math.min(80, Math.abs(Number(query.baseThresholdPct) || 20)));
  const marketRegime = ['bull', 'neutral', 'bear', 'panic'].includes(String(query.marketRegime))
    ? String(query.marketRegime)
    : 'bull';
  const volOverride = !query.volatilityTier || query.volatilityTier === 'auto' ? 'auto' : String(query.volatilityTier);
  const useRegimeAdjustments = query.useRegimeAdjustments !== false && query.useRegimeAdjustments !== 'false';
  const minRvol = Math.max(0.5, Number(query.minRvol) || 1.5);
  const minLowerWickPct = Math.max(5, Number(query.minLowerWickPct) || 35);
  const slBufferPct = Math.max(0, Math.min(10, Number(query.slBufferPct ?? 0.5)));
  const exitTargetDevPct = Number.isFinite(Number(query.exitTargetDevPct)) ? Number(query.exitTargetDevPct) : 0;
  const timeframe = ['1h', '4h', '1d'].includes(String(query.timeframe)) ? String(query.timeframe) : '1d';
  const leaderSurgePct = Math.max(0.5, Number(query.leaderSurgePct) || 3.0);
  const nowMs = Date.now();

  const opts = { maPeriod, baseThresholdPct, marketRegime, volOverride, useRegimeAdjustments, minRvol, minLowerWickPct, slBufferPct, exitTargetDevPct, timeframe };
  const candidates = BNF_UNIVERSE_PROFILES.map((p) => evaluateCandidate(p, opts, nowMs));

  const stageRank = { EXHAUSTION_READY: 0, OVERSOLD_WAIT: 1, APPROACHING: 2, EXTENDED: 3, INSUFFICIENT: 4 };
  candidates.sort((a, b) => ((stageRank[a.stage] ?? 9) - (stageRank[b.stage] ?? 9)) || (a.deviationPct - b.deviationPct));

  const bySector = new Map();
  for (const c of candidates) {
    if (!bySector.has(c.sector)) bySector.set(c.sector, []);
    bySector.get(c.sector).push({
      symbol: c.symbol,
      sector: c.sector,
      price: c.price,
      changePct: c.dayChangePct,
      volume24h: c.volume24h,
      deviationPct: c.deviationPct,
      sma: c.sma,
      exhaustionReady: c.stage === 'EXHAUSTION_READY',
    });
  }

  const sectorGroups = [];
  for (const [sector, members] of bySector.entries()) {
    if (members.length < 2) continue;
    const sorted = [...members].sort((a, b) => b.changePct - a.changePct);
    const leader = sorted[0];
    const avgChange = members.reduce((acc, m) => acc + m.changePct, 0) / members.length;
    const leaderSurgeActive = leader.changePct >= leaderSurgePct;
    const spreadPct = leader.changePct - sorted[sorted.length - 1].changePct;
    const maxLaggardPct = leaderSurgePct * 0.45;
    const peers = sorted.map((m) => {
      const gapToLeaderPct = Number((leader.changePct - m.changePct).toFixed(2));
      const isLaggard = leaderSurgeActive && m.symbol !== leader.symbol && m.changePct <= maxLaggardPct && gapToLeaderPct >= leaderSurgePct * 0.5;
      const rawScore = gapToLeaderPct * 14 + (m.deviationPct < 0 ? Math.min(30, Math.abs(m.deviationPct)) : 0);
      return { ...m, gapToLeaderPct, sympathyScore: Math.round(clamp(rawScore, 0, 100)), isLaggard };
    });
    sectorGroups.push({
      sector,
      leader,
      leaderSurgeActive,
      avgChangePct: Number(avgChange.toFixed(2)),
      spreadPct: Number(spreadPct.toFixed(2)),
      laggards: peers.filter((p) => p.isLaggard),
      peers,
    });
  }
  sectorGroups.sort((a, b) => b.spreadPct - a.spreadPct);

  const summary = {
    totalScanned: candidates.length,
    exhaustionReadyCount: candidates.filter((c) => c.stage === 'EXHAUSTION_READY').length,
    oversoldWaitCount: candidates.filter((c) => c.stage === 'OVERSOLD_WAIT').length,
    approachingCount: candidates.filter((c) => c.stage === 'APPROACHING').length,
    sectorLaggardCount: sectorGroups.reduce((acc, g) => acc + g.laggards.length, 0),
    activeSurgeSectors: sectorGroups.filter((g) => g.leaderSurgeActive).length,
    maPeriod,
    timeframe,
    marketRegime,
    baseThresholdPct,
    updatedAt: nowMs,
    source: 'local',
    dataOrigin: 'synthetic',
  };

  return { summary, candidates, sectorGroups };
}

/**
 * A successful HTTP response is not proof that its candles came from a market.
 * Older untagged servers remain browsable, but cannot submit paper orders.
 */
export function getBnfScanOrigin(scanData) {
  const summary = scanData?.summary;
  if (summary?.dataOrigin === 'synthetic' || summary?.source === 'local') return 'synthetic';
  if (summary?.dataOrigin === 'market') return 'market';
  return 'unknown';
}

export function canUseBnfOrderLevels(scanData, loading = false) {
  return !loading && getBnfScanOrigin(scanData) === 'market' && (scanData?.candidates?.length ?? 0) > 0;
}

export async function fetchBnfScan(requestScan, params) {
  try {
    const response = await requestScan(params);
    if (Array.isArray(response?.data?.candidates)) return response.data;
  } catch {
    // An unavailable API is a demo-only experience, not a market-data source.
  }
  return runBnfClientUniverseScan(params);
}

/** Guard the actual POST, in addition to disabling the view's action button. */
export async function submitBnfPaperOrder(scanData, loading, postOrder, payload) {
  if (!canUseBnfOrderLevels(scanData, loading)) {
    throw new Error('Paper orders require a market-data scan.');
  }
  return postOrder(payload);
}
