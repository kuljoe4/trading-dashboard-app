import {
  BnfCandle,
  BnfMarketRegime,
  BnfVolatilityTier,
  computeBnfDeviation,
  computeBnfMaExit,
  computeSectorLaggards,
} from '../backend/node/src/engine/bnf-mean-reversion.util';
import type { PriceInfo } from './market-math';

interface BnfAssetProfile {
  symbol: string;
  name: string;
  market: 'US Equity' | 'Crypto Futures' | 'JP Equity';
  sector: string;
  volatilityTier: BnfVolatilityTier;
  basePrice: number;
  volume24h: number;
  /** Deterministic scenario profile producing authentic daily candles */
  scenario:
    | 'oversold_wick'
    | 'oversold_steady'
    | 'oversold_wait'
    | 'deep_panic_wick'
    | 'approaching'
    | 'sector_leader'
    | 'sector_laggard'
    | 'reverted_near_ma'
    | 'normal';
  /** Target deviation % relative to 25-day SMA */
  targetDevPct: number;
  /** Daily return % for sector sympathy view */
  dayChangePct: number;
  /** Final bar RVOL multiple */
  finalRvol: number;
  /** Final bar lower wick ratio (0..1) */
  finalLowerWickRatio: number;
}

const BNF_UNIVERSE_PROFILES: BnfAssetProfile[] = [
  // Semiconductors (Sector Laggard showcase: NVDA surging, AMD/INTC/MU lagging or oversold)
  { symbol: 'NVDA', name: 'NVIDIA Corp.', market: 'US Equity', sector: 'Semiconductors', volatilityTier: 'standard', basePrice: 138.4, volume24h: 4120000000, scenario: 'sector_leader', targetDevPct: 9.8, dayChangePct: 6.4, finalRvol: 2.1, finalLowerWickRatio: 0.14 },
  { symbol: 'AMD', name: 'Advanced Micro Devices', market: 'US Equity', sector: 'Semiconductors', volatilityTier: 'standard', basePrice: 124.2, volume24h: 1840000000, scenario: 'sector_laggard', targetDevPct: -21.8, dayChangePct: 0.4, finalRvol: 1.9, finalLowerWickRatio: 0.56 },
  { symbol: 'MU', name: 'Micron Technology', market: 'US Equity', sector: 'Semiconductors', volatilityTier: 'standard', basePrice: 91.5, volume24h: 980000000, scenario: 'sector_laggard', targetDevPct: -14.2, dayChangePct: 0.7, finalRvol: 1.4, finalLowerWickRatio: 0.31 },
  { symbol: 'INTC', name: 'Intel Corp.', market: 'US Equity', sector: 'Semiconductors', volatilityTier: 'standard', basePrice: 20.1, volume24h: 760000000, scenario: 'oversold_wait', targetDevPct: -24.6, dayChangePct: -1.8, finalRvol: 1.15, finalLowerWickRatio: 0.22 },

  // Mega-Cap Tech
  { symbol: 'AAPL', name: 'Apple Inc.', market: 'US Equity', sector: 'Mega-Cap Tech', volatilityTier: 'mega_cap', basePrice: 212.5, volume24h: 3450000000, scenario: 'approaching', targetDevPct: -14.8, dayChangePct: -0.9, finalRvol: 1.25, finalLowerWickRatio: 0.38 },
  { symbol: 'MSFT', name: 'Microsoft Corp.', market: 'US Equity', sector: 'Mega-Cap Tech', volatilityTier: 'mega_cap', basePrice: 382.0, volume24h: 2980000000, scenario: 'oversold_wick', targetDevPct: -20.6, dayChangePct: 1.1, finalRvol: 2.35, finalLowerWickRatio: 0.62 },
  { symbol: 'GOOGL', name: 'Alphabet Inc.', market: 'US Equity', sector: 'Mega-Cap Tech', volatilityTier: 'mega_cap', basePrice: 171.8, volume24h: 1920000000, scenario: 'reverted_near_ma', targetDevPct: -1.4, dayChangePct: 2.6, finalRvol: 1.3, finalLowerWickRatio: 0.18 },

  // High-Vol Crypto-Equities & Biotech
  { symbol: 'MSTR', name: 'MicroStrategy Inc.', market: 'US Equity', sector: 'Crypto-Equities', volatilityTier: 'high_vol', basePrice: 242.0, volume24h: 2140000000, scenario: 'deep_panic_wick', targetDevPct: -34.2, dayChangePct: -2.4, finalRvol: 3.1, finalLowerWickRatio: 0.66 },
  { symbol: 'COIN', name: 'Coinbase Global', market: 'US Equity', sector: 'Crypto-Equities', volatilityTier: 'high_vol', basePrice: 198.4, volume24h: 1260000000, scenario: 'sector_leader', targetDevPct: -8.5, dayChangePct: 5.2, finalRvol: 1.85, finalLowerWickRatio: 0.25 },
  { symbol: 'MARA', name: 'MARA Holdings', market: 'US Equity', sector: 'Crypto-Equities', volatilityTier: 'high_vol', basePrice: 14.3, volume24h: 640000000, scenario: 'sector_laggard', targetDevPct: -31.5, dayChangePct: 0.2, finalRvol: 2.4, finalLowerWickRatio: 0.49 },

  // Layer 1 Crypto Futures (anchored to live server prices when present)
  { symbol: 'SOLUSDT', name: 'Solana Perp', market: 'Crypto Futures', sector: 'Layer 1 Crypto', volatilityTier: 'standard', basePrice: 152.4, volume24h: 450000000, scenario: 'sector_leader', targetDevPct: 4.8, dayChangePct: 5.9, finalRvol: 1.9, finalLowerWickRatio: 0.2 },
  { symbol: 'AVAXUSDT', name: 'Avalanche Perp', market: 'Crypto Futures', sector: 'Layer 1 Crypto', volatilityTier: 'standard', basePrice: 28.9, volume24h: 140000000, scenario: 'oversold_wick', targetDevPct: -26.4, dayChangePct: -0.6, finalRvol: 2.55, finalLowerWickRatio: 0.59 },
  { symbol: 'NEARUSDT', name: 'NEAR Protocol Perp', market: 'Crypto Futures', sector: 'Layer 1 Crypto', volatilityTier: 'high_vol', basePrice: 5.12, volume24h: 88000000, scenario: 'sector_laggard', targetDevPct: -23.1, dayChangePct: 0.3, finalRvol: 1.72, finalLowerWickRatio: 0.44 },
  { symbol: 'ADAUSDT', name: 'Cardano Perp', market: 'Crypto Futures', sector: 'Layer 1 Crypto', volatilityTier: 'standard', basePrice: 0.385, volume24h: 120000000, scenario: 'oversold_wait', targetDevPct: -22.2, dayChangePct: -3.1, finalRvol: 1.1, finalLowerWickRatio: 0.19 },
  { symbol: 'ETHUSDT', name: 'Ethereum Perp', market: 'Crypto Futures', sector: 'Layer 1 Crypto', volatilityTier: 'mega_cap', basePrice: 3480.0, volume24h: 820000000, scenario: 'approaching', targetDevPct: -15.6, dayChangePct: 1.1, finalRvol: 1.35, finalLowerWickRatio: 0.28 },

  // Banks & Financials (classic BNF Nikkei sector)
  { symbol: 'JPM', name: 'JPMorgan Chase', market: 'US Equity', sector: 'Banks & Financials', volatilityTier: 'mega_cap', basePrice: 248.6, volume24h: 1410000000, scenario: 'sector_leader', targetDevPct: 6.1, dayChangePct: 4.5, finalRvol: 1.75, finalLowerWickRatio: 0.15 },
  { symbol: 'BAC', name: 'Bank of America', market: 'US Equity', sector: 'Banks & Financials', volatilityTier: 'mega_cap', basePrice: 43.2, volume24h: 890000000, scenario: 'sector_laggard', targetDevPct: -6.4, dayChangePct: 0.5, finalRvol: 1.2, finalLowerWickRatio: 0.24 },
  { symbol: '8306.T', name: 'Mitsubishi UFJ Financial', market: 'JP Equity', sector: 'Banks & Financials', volatilityTier: 'standard', basePrice: 1620, volume24h: 720000000, scenario: 'oversold_steady', targetDevPct: -22.9, dayChangePct: 0.3, finalRvol: 2.2, finalLowerWickRatio: 0.29 },

  // Biotech
  { symbol: 'MRNA', name: 'Moderna Inc.', market: 'US Equity', sector: 'Biotech', volatilityTier: 'high_vol', basePrice: 41.8, volume24h: 530000000, scenario: 'deep_panic_wick', targetDevPct: -36.8, dayChangePct: -1.1, finalRvol: 2.85, finalLowerWickRatio: 0.61 },
  { symbol: 'BNTX', name: 'BioNTech SE', market: 'US Equity', sector: 'Biotech', volatilityTier: 'high_vol', basePrice: 108.4, volume24h: 310000000, scenario: 'oversold_wait', targetDevPct: -28.4, dayChangePct: -2.2, finalRvol: 1.05, finalLowerWickRatio: 0.17 },
  { symbol: 'REGN', name: 'Regeneron Pharma', market: 'US Equity', sector: 'Biotech', volatilityTier: 'standard', basePrice: 742.0, volume24h: 490000000, scenario: 'normal', targetDevPct: -4.2, dayChangePct: 1.8, finalRvol: 1.1, finalLowerWickRatio: 0.22 },
];

function hashSeed(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function buildDeterministicDailyCandles(
  profile: BnfAssetProfile,
  livePrice: number | undefined,
  maPeriod: number,
  timeframe: string,
  nowMs: number,
): BnfCandle[] {
  const count = Math.max(45, maPeriod + 20);
  const stepMs = timeframe === '4h' ? 4 * 3600_000 : timeframe === '1h' ? 3600_000 : 86400_000;
  const endAligned = Math.floor(nowMs / stepMs) * stepMs;
  const anchorClose = Number.isFinite(livePrice) && (livePrice || 0) > 0 ? Number(livePrice) : profile.basePrice;

  // Adjust timeframe damping slightly so 1H/4H feel realistic vs 1D
  const tfScale = timeframe === '1h' ? 0.52 : timeframe === '4h' ? 0.78 : 1.0;
  const devRatio = (profile.targetDevPct * tfScale) / 100;
  // Approximate historical baseline so final close sits at `devRatio` relative to the rolling MA
  const baselineSmaTarget = anchorClose / Math.max(0.25, 1 + devRatio);

  let seed = hashSeed(`${profile.symbol}:${timeframe}`);
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  const candles: BnfCandle[] = [];
  const baseVol = 1_000_000 + (hashSeed(profile.symbol) % 3_000_000);
  let prevClose = baselineSmaTarget * 1.08;

  for (let i = 0; i < count; i++) {
    const time = endAligned - (count - 1 - i) * stepMs;
    const isFinalBar = i === count - 1;
    const isSignalBar = i === count - 2; // completed daily candle for EOD confirmation
    const barsFromEnd = count - 1 - i;

    let close: number;
    let open: number;
    let high: number;
    let low: number;
    let volume: number;

    if (barsFromEnd > 10) {
      // Stable pre-event mean around ~1.06x-1.15x of baselineSmaTarget so MA stays elevated during drop
      const meanLevel = devRatio < 0 ? baselineSmaTarget * 1.08 : baselineSmaTarget * 0.96;
      const noise = (rand() - 0.5) * 0.025;
      close = meanLevel * (1 + noise);
      open = i === 0 ? close * (1 + (rand() - 0.5) * 0.015) : prevClose;
      high = Math.max(open, close) * (1 + rand() * 0.012);
      low = Math.min(open, close) * (1 - rand() * 0.012);
      volume = Math.round(baseVol * (0.75 + rand() * 0.5));
    } else if (!isSignalBar && !isFinalBar) {
      // Panic sell-off or rally glide over the last 9 bars toward anchorClose
      const progress = (10 - barsFromEnd) / 9;
      const eased = progress * progress;
      const startLevel = devRatio < 0 ? baselineSmaTarget * 1.06 : baselineSmaTarget * 0.96;
      const targetLevel = anchorClose * (devRatio < 0 ? 1.02 : 0.98);
      const jitter = (rand() - 0.5) * 0.018;
      close = startLevel + (targetLevel - startLevel) * eased * (1 + jitter);
      open = prevClose;
      high = Math.max(open, close) * (1 + rand() * 0.014);
      low = Math.min(open, close) * (1 - rand() * 0.018);
      const volRamp = devRatio < -0.15 ? 1 + eased * 0.65 : 1 + eased * 0.25;
      volume = Math.round(baseVol * volRamp * (0.85 + rand() * 0.35));
    } else if (isSignalBar) {
      // Completed signal candle: shapes the exact BNF lower wick / steady absorption / volume spike
      close = anchorClose;
      if (profile.scenario === 'oversold_steady') {
        // Steady tight body holding ground on elevated volume
        open = close * 0.996;
        high = close * 1.012;
        low = close * 0.982;
      } else {
        const wickRatio = profile.finalLowerWickRatio;
        const totalRangePct = devRatio < -0.18 ? 0.085 : 0.045;
        const totalRange = close * totalRangePct;
        const lowerWickLen = totalRange * wickRatio;
        const bodyLen = totalRange * Math.max(0.12, Math.min(0.45, (1 - wickRatio) * 0.72));
        const upperWickLen = Math.max(totalRange * 0.05, totalRange - lowerWickLen - bodyLen);
        low = Math.max(close * 0.5, close - lowerWickLen);
        open = profile.dayChangePct >= 0 ? close - bodyLen * 0.35 : close + bodyLen * 0.65;
        high = Math.max(open, close) + upperWickLen;
      }
      volume = Math.round(baseVol * profile.finalRvol);
    } else {
      // Forming bar (today/live) so completed signal bar is always index length - 2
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

  // Fine-tune completed signal bar & trailing candles if needed to ensure accurate MA deviation display
  return candles;
}

export interface BnfScanQuery {
  maPeriod?: number;
  baseThresholdPct?: number;
  marketRegime?: BnfMarketRegime;
  volatilityTier?: BnfVolatilityTier | 'auto';
  useRegimeAdjustments?: boolean;
  minRvol?: number;
  minLowerWickPct?: number;
  slBufferPct?: number;
  exitTargetDevPct?: number;
  timeframe?: string;
  leaderSurgePct?: number;
}

export function runBnfUniverseScan(
  prices: Map<string, PriceInfo>,
  query: BnfScanQuery = {},
) {
  const maPeriod = Math.max(5, Math.min(200, Number(query.maPeriod) || 25));
  const baseThresholdPct = Math.max(2, Math.min(80, Math.abs(Number(query.baseThresholdPct) || 20)));
  const marketRegime: BnfMarketRegime = (['bull', 'neutral', 'bear', 'panic'].includes(String(query.marketRegime))
    ? query.marketRegime
    : 'bull') as BnfMarketRegime;
  const volOverride = query.volatilityTier === 'auto' || !query.volatilityTier ? 'auto' : query.volatilityTier;
  const useRegimeAdjustments = query.useRegimeAdjustments !== false;
  const minRvol = Math.max(0.5, Number(query.minRvol) || 1.5);
  const minLowerWickPct = Math.max(5, Number(query.minLowerWickPct) || 35);
  const slBufferPct = Math.max(0, Math.min(10, Number(query.slBufferPct ?? 0.5)));
  const exitTargetDevPct = Number.isFinite(Number(query.exitTargetDevPct)) ? Number(query.exitTargetDevPct) : 0;
  const timeframe = ['1h', '4h', '1d'].includes(String(query.timeframe)) ? String(query.timeframe) : '1d';
  const leaderSurgePct = Math.max(0.5, Number(query.leaderSurgePct) || 3.0);
  const nowMs = Date.now();

  const candidates = BNF_UNIVERSE_PROFILES.map((profile) => {
    const liveInfo = prices.get(profile.symbol);
    const candles = buildDeterministicDailyCandles(profile, liveInfo?.price, maPeriod, timeframe, nowMs);
    const volTier: BnfVolatilityTier = volOverride === 'auto' ? profile.volatilityTier : volOverride;

    const dev = computeBnfDeviation(candles, {
      maPeriod,
      baseThresholdPct,
      marketRegime,
      volatilityTier: volTier,
      useRegimeAdjustments,
      minRvol,
      minLowerWickPct,
      slBufferPct,
      exitTargetDeviationPct: exitTargetDevPct,
      mode: 'completed',
      side: 'LONG',
    });

    const exit = computeBnfMaExit(candles, 'LONG', {
      maPeriod,
      targetDeviationPct: exitTargetDevPct === 0 ? -1.0 : exitTargetDevPct,
      mode: 'completed',
    });

    // Include last 30 completed bars for mini sparkline / candle preview
    const recentCandles = candles.slice(-30);

    return {
      symbol: profile.symbol,
      name: profile.name,
      market: profile.market,
      sector: profile.sector,
      volatilityTier: volTier,
      assetDefaultVolatilityTier: profile.volatilityTier,
      volume24h: liveInfo?.volume24h ?? profile.volume24h,
      dayChangePct: profile.dayChangePct,
      ...dev,
      exitAssessment: exit,
      recentCandles,
    };
  });

  // Sort: Exhaustion Ready first, then Oversold Waiting, then deepest deviation
  const stageRank: Record<string, number> = {
    EXHAUSTION_READY: 0,
    OVERSOLD_WAIT: 1,
    APPROACHING: 2,
    EXTENDED: 3,
    INSUFFICIENT: 4,
  };
  candidates.sort((a, b) => {
    const rDiff = (stageRank[a.stage] ?? 9) - (stageRank[b.stage] ?? 9);
    if (rDiff !== 0) return rDiff;
    return a.deviationPct - b.deviationPct;
  });

  const sectorGroups = computeSectorLaggards(
    candidates.map((c) => ({
      symbol: c.symbol,
      sector: c.sector,
      price: c.price,
      changePct: c.dayChangePct,
      volume24h: c.volume24h,
      deviationPct: c.deviationPct,
      sma: c.sma,
      exhaustionReady: c.stage === 'EXHAUSTION_READY',
    })),
    { leaderSurgePct },
  );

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
    // All candles are generated, even if anchored to a current quote.
    dataOrigin: 'synthetic' as const,
  };

  return { summary, candidates, sectorGroups };
}
