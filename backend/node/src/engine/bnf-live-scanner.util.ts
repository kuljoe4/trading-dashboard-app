import {
  type BnfCandle,
  type BnfMarketRegime,
  type BnfVolatilityTier,
  computeBnfDeviation,
  computeBnfMaExit,
  computeSectorLaggards,
} from './bnf-mean-reversion.util.ts';

export interface BnfCryptoAsset {
  symbol: string;
  name: string;
  sector: string;
  volatilityTier: BnfVolatilityTier;
}

/**
 * Curated, liquid USDT-M perpetual universe grouped into correlated sectors
 * for BNF mean-reversion and sector-laggard scanning.
 * Fixed allowlist prevents untrusted symbol strings from reaching outbound URLs.
 */
export const BNF_CRYPTO_UNIVERSE: readonly BnfCryptoAsset[] = [
  // Layer 1 Crypto
  { symbol: 'BTCUSDT', name: 'Bitcoin Perp', sector: 'Layer 1 Crypto', volatilityTier: 'mega_cap' },
  { symbol: 'ETHUSDT', name: 'Ethereum Perp', sector: 'Layer 1 Crypto', volatilityTier: 'mega_cap' },
  { symbol: 'SOLUSDT', name: 'Solana Perp', sector: 'Layer 1 Crypto', volatilityTier: 'standard' },
  { symbol: 'AVAXUSDT', name: 'Avalanche Perp', sector: 'Layer 1 Crypto', volatilityTier: 'standard' },
  { symbol: 'ADAUSDT', name: 'Cardano Perp', sector: 'Layer 1 Crypto', volatilityTier: 'standard' },
  { symbol: 'NEARUSDT', name: 'NEAR Protocol Perp', sector: 'Layer 1 Crypto', volatilityTier: 'high_vol' },
  { symbol: 'SUIUSDT', name: 'Sui Perp', sector: 'Layer 1 Crypto', volatilityTier: 'high_vol' },

  // Layer 2 & Scaling
  { symbol: 'ARBUSDT', name: 'Arbitrum Perp', sector: 'Layer 2 & Scaling', volatilityTier: 'standard' },
  { symbol: 'OPUSDT', name: 'Optimism Perp', sector: 'Layer 2 & Scaling', volatilityTier: 'standard' },
  { symbol: 'POLUSDT', name: 'Polygon Perp', sector: 'Layer 2 & Scaling', volatilityTier: 'standard' },

  // DeFi
  { symbol: 'AAVEUSDT', name: 'Aave Perp', sector: 'DeFi', volatilityTier: 'standard' },
  { symbol: 'UNIUSDT', name: 'Uniswap Perp', sector: 'DeFi', volatilityTier: 'standard' },
  { symbol: 'LINKUSDT', name: 'Chainlink Perp', sector: 'DeFi', volatilityTier: 'standard' },
  { symbol: 'MKRUSDT', name: 'Maker Perp', sector: 'DeFi', volatilityTier: 'standard' },

  // High-Beta & Momentum
  { symbol: 'DOGEUSDT', name: 'Dogecoin Perp', sector: 'High-Beta Crypto', volatilityTier: 'high_vol' },
  { symbol: 'WIFUSDT', name: 'dogwifhat Perp', sector: 'High-Beta Crypto', volatilityTier: 'high_vol' },
  { symbol: 'FETUSDT', name: 'ASI Alliance Perp', sector: 'High-Beta Crypto', volatilityTier: 'high_vol' },
  { symbol: 'INJUSDT', name: 'Injective Perp', sector: 'High-Beta Crypto', volatilityTier: 'high_vol' },
];

export type BnfScanTimeframe = '1h' | '4h' | '1d';

export interface BnfLiveScanQuery {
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
  refresh?: boolean;
}

export interface BnfCachedCandleEntry {
  candles: BnfCandle[];
  fetchedAt: number;
  expiresAt: number;
  source: 'ram' | 'rest';
}

export interface BnfLiveScanOptions {
  /** Optional RAM/DB lookup (e.g. KlineStoreService) to avoid REST calls when candles are already buffered */
  getBufferedCandles?: (symbol: string, timeframe: BnfScanTimeframe, minCount: number) => BnfCandle[] | null;
  /** Optional ticker lookup for 24h volume & change % */
  getTickerMeta?: (symbol: string) => { volume24h?: number; changePct?: number } | null;
  /** Optional guard returning a reason string to skip outbound REST calls (e.g. banned, geo-blocked, weight >= 70%) */
  shouldSkipRestFetch?: () => string | null;
  /** Optional custom fetch base (defaults strictly to https://fapi.binance.com) */
  restBase?: 'https://fapi.binance.com' | 'https://testnet.binancefuture.com';
  /** Inter-request delay in ms for sequential fetching (defaults to 150ms) */
  delayMs?: number;
  /** Optional fetch implementation (for testing) */
  fetchImpl?: typeof fetch;
  /** Optional clock override (for testing) */
  nowMs?: number;
}

const ALLOWED_REST_BASES = new Set([
  'https://fapi.binance.com',
  'https://testnet.binancefuture.com',
]);

const BINANCE_WEIGHT_LIMIT_1M = 2400;
const WEIGHT_GUARD_RATIO = 0.7;
const REQUEST_TIMEOUT_MS = 6000;
const MAX_CACHE_ENTRIES = BNF_CRYPTO_UNIVERSE.length * 3;

const DEFAULT_TTL_MS: Record<BnfScanTimeframe, number> = {
  '1h': 5 * 60_000,
  '4h': 15 * 60_000,
  '1d': 30 * 60_000,
};

const STEP_MS: Record<BnfScanTimeframe, number> = {
  '1h': 3600_000,
  '4h': 4 * 3600_000,
  '1d': 86400_000,
};

// Bounded per-process cache (at most 18 symbols * 3 timeframes = 54 entries)
const liveCandleCache = new Map<string, BnfCachedCandleEntry>();

export function clearBnfLiveCandleCache(): void {
  liveCandleCache.clear();
}

export function normalizeBnfScanQuery(query: BnfLiveScanQuery = {}) {
  const maPeriod = Math.max(5, Math.min(200, Math.round(Number(query.maPeriod) || 25)));
  const baseThresholdPct = Math.max(2, Math.min(80, Math.abs(Number(query.baseThresholdPct) || 20)));
  const marketRegime: BnfMarketRegime = (
    ['bull', 'neutral', 'bear', 'panic'].includes(String(query.marketRegime))
      ? String(query.marketRegime)
      : 'bull'
  ) as BnfMarketRegime;
  const volRaw = String(query.volatilityTier || 'auto');
  const volOverride: BnfVolatilityTier | 'auto' = (
    ['mega_cap', 'standard', 'high_vol'].includes(volRaw) ? volRaw : 'auto'
  ) as BnfVolatilityTier | 'auto';
  const useRegimeAdjustments = query.useRegimeAdjustments !== false;
  const minRvol = Math.max(0.5, Math.min(20, Number(query.minRvol) || 1.5));
  const minLowerWickPct = Math.max(5, Math.min(95, Number(query.minLowerWickPct) || 35));
  const slBufferPct = Math.max(0, Math.min(10, Number(query.slBufferPct ?? 0.5)));
  const exitTargetDevPctRaw = Number(query.exitTargetDevPct);
  const exitTargetDevPct = Number.isFinite(exitTargetDevPctRaw) ? Math.max(-50, Math.min(50, exitTargetDevPctRaw)) : 0;
  const timeframe: BnfScanTimeframe = (
    ['1h', '4h', '1d'].includes(String(query.timeframe)) ? String(query.timeframe) : '1d'
  ) as BnfScanTimeframe;
  const leaderSurgePct = Math.max(0.5, Math.min(50, Number(query.leaderSurgePct) || 3.0));
  const refresh = query.refresh === true;

  return {
    maPeriod,
    baseThresholdPct,
    marketRegime,
    volOverride,
    useRegimeAdjustments,
    minRvol,
    minLowerWickPct,
    slBufferPct,
    exitTargetDevPct,
    timeframe,
    leaderSurgePct,
    refresh,
  };
}

export function getBnfCacheExpiryMs(timeframe: BnfScanTimeframe, nowMs: number): number {
  const step = STEP_MS[timeframe];
  const nextBoundary = (Math.floor(nowMs / step) + 1) * step;
  const ttlExpiry = nowMs + DEFAULT_TTL_MS[timeframe];
  // Never serve a candle beyond its close boundary or longer than the TTL cap
  return Math.min(nextBoundary + 5_000, ttlExpiry);
}

export function parseBinanceKlineRows(rows: unknown, nowMs = Date.now()): BnfCandle[] {
  if (!Array.isArray(rows)) return [];
  const candles: BnfCandle[] = [];
  for (const row of rows) {
    if (!Array.isArray(row) || row.length < 7) continue;
    const openTime = Number(row[0]);
    const open = Number(row[1]);
    const high = Number(row[2]);
    const low = Number(row[3]);
    const close = Number(row[4]);
    const volume = Number(row[5]);
    const closeTime = Number(row[6]);
    if (
      !Number.isFinite(openTime) ||
      !Number.isFinite(open) || open <= 0 ||
      !Number.isFinite(high) || high <= 0 ||
      !Number.isFinite(low) || low <= 0 ||
      !Number.isFinite(close) || close <= 0 ||
      !Number.isFinite(volume) || volume < 0
    ) {
      continue;
    }
    const isClosed = Number.isFinite(closeTime) ? closeTime < nowMs : true;
    candles.push({
      time: openTime,
      open,
      high,
      low,
      close,
      volume,
      isFinal: isClosed,
      isClosed,
    });
  }
  return candles;
}

function getCacheKey(symbol: string, timeframe: BnfScanTimeframe): string {
  return `${symbol}_${timeframe}`;
}

function setCacheEntry(key: string, entry: BnfCachedCandleEntry): void {
  if (!liveCandleCache.has(key) && liveCandleCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = liveCandleCache.keys().next().value;
    if (oldestKey) liveCandleCache.delete(oldestKey);
  }
  liveCandleCache.set(key, entry);
}

async function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) return;
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchSymbolKlines(
  restBase: string,
  symbol: string,
  timeframe: BnfScanTimeframe,
  limit: number,
  fetchImpl: typeof fetch,
  nowMs: number,
): Promise<{ candles: BnfCandle[]; usedWeight1m: number | null; status: number }> {
  const safeLimit = Math.max(45, Math.min(240, Math.round(limit)));
  const url = `${restBase}/fapi/v1/klines?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(timeframe)}&limit=${safeLimit}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, {
      method: 'GET',
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    const weightHeader = res.headers?.get?.('x-mbx-used-weight-1m');
    const parsedWeight = weightHeader !== null && weightHeader !== undefined ? Number(weightHeader) : NaN;
    const usedWeight1m = Number.isFinite(parsedWeight) ? parsedWeight : null;
    if (!res.ok) {
      return { candles: [], usedWeight1m, status: res.status };
    }
    const raw = await res.json();
    return { candles: parseBinanceKlineRows(raw, nowMs), usedWeight1m, status: res.status };
  } finally {
    clearTimeout(timeout);
  }
}

export async function fetchLiveBnfCryptoScan(
  rawQuery: BnfLiveScanQuery = {},
  options: BnfLiveScanOptions = {},
) {
  const q = normalizeBnfScanQuery(rawQuery);
  const nowMs = options.nowMs ?? Date.now();
  const fetchImpl = options.fetchImpl ?? fetch;
  const delayMs = Math.max(0, Math.min(1000, options.delayMs ?? 150));
  const restBase = ALLOWED_REST_BASES.has(options.restBase || '')
    ? (options.restBase as string)
    : 'https://fapi.binance.com';

  // Fetch enough bars for the requested MA period + lookback buffer (<= 99 costs weight 1)
  const requiredCandles = Math.max(45, q.maPeriod + 20);
  const requestLimit = requiredCandles <= 99 ? 99 : Math.min(240, requiredCandles + 10);

  let restRequestsMade = 0;
  let cacheHits = 0;
  let ramHits = 0;
  let oldestFetchedAt = nowMs;
  let latestFetchedAt = 0;
  let skippedReason: string | null = null;
  let rateLimitAborted = false;
  let failedSymbols: string[] = [];
  let maxObservedWeight: number | null = null;

  const candleBySymbol = new Map<string, BnfCandle[]>();

  for (const asset of BNF_CRYPTO_UNIVERSE) {
    const cacheKey = getCacheKey(asset.symbol, q.timeframe);

    // 1. Prefer existing engine RAM buffer when sufficient (0 REST weight)
    if (!q.refresh && options.getBufferedCandles) {
      const buffered = options.getBufferedCandles(asset.symbol, q.timeframe, requiredCandles);
      if (Array.isArray(buffered) && buffered.length >= requiredCandles) {
        candleBySymbol.set(asset.symbol, buffered);
        ramHits += 1;
        latestFetchedAt = Math.max(latestFetchedAt, nowMs);
        oldestFetchedAt = Math.min(oldestFetchedAt, nowMs);
        continue;
      }
    }

    // 2. Use fresh in-memory cache entry (0 REST weight)
    const cached = liveCandleCache.get(cacheKey);
    if (
      !q.refresh &&
      cached &&
      cached.expiresAt > nowMs &&
      cached.candles.length >= requiredCandles
    ) {
      candleBySymbol.set(asset.symbol, cached.candles);
      cacheHits += 1;
      oldestFetchedAt = Math.min(oldestFetchedAt, cached.fetchedAt);
      latestFetchedAt = Math.max(latestFetchedAt, cached.fetchedAt);
      continue;
    }

    // 3. Respect engine ban/geo/weight guards before making any outbound request
    if (rateLimitAborted) {
      if (cached && cached.candles.length >= requiredCandles) {
        candleBySymbol.set(asset.symbol, cached.candles);
        cacheHits += 1;
      } else {
        failedSymbols.push(asset.symbol);
      }
      continue;
    }

    const skip = options.shouldSkipRestFetch?.() ?? null;
    if (skip) {
      skippedReason = skip;
      rateLimitAborted = true;
      if (cached && cached.candles.length >= requiredCandles) {
        candleBySymbol.set(asset.symbol, cached.candles);
        cacheHits += 1;
      } else {
        failedSymbols.push(asset.symbol);
      }
      continue;
    }

    // 4. Sequential spacing avoids bursts (AGENTS.md §8)
    if (restRequestsMade > 0 && delayMs > 0) {
      await sleepMs(delayMs + Math.floor(Math.random() * Math.min(100, delayMs)));
    }

    try {
      restRequestsMade += 1;
      const res = await fetchSymbolKlines(restBase, asset.symbol, q.timeframe, requestLimit, fetchImpl, nowMs);
      if (res.usedWeight1m !== null) {
        maxObservedWeight = maxObservedWeight === null ? res.usedWeight1m : Math.max(maxObservedWeight, res.usedWeight1m);
        if (res.usedWeight1m >= BINANCE_WEIGHT_LIMIT_1M * WEIGHT_GUARD_RATIO) {
          skippedReason = `Paused outbound fetches at ${res.usedWeight1m}/${BINANCE_WEIGHT_LIMIT_1M} weight (70% guard).`;
          rateLimitAborted = true;
        }
      }
      if (res.status === 418 || res.status === 429) {
        skippedReason = `Exchange rate limit (${res.status}). Serving cached pairs only.`;
        rateLimitAborted = true;
        if (cached && cached.candles.length >= requiredCandles) {
          candleBySymbol.set(asset.symbol, cached.candles);
          cacheHits += 1;
        } else {
          failedSymbols.push(asset.symbol);
        }
        continue;
      }
      if (res.status === 451) {
        skippedReason = 'Binance Futures API is geo-restricted from this server region (HTTP 451).';
        rateLimitAborted = true;
        failedSymbols.push(asset.symbol);
        continue;
      }
      if (res.candles.length >= requiredCandles) {
        setCacheEntry(cacheKey, {
          candles: res.candles,
          fetchedAt: nowMs,
          expiresAt: getBnfCacheExpiryMs(q.timeframe, nowMs),
          source: 'rest',
        });
        candleBySymbol.set(asset.symbol, res.candles);
        oldestFetchedAt = Math.min(oldestFetchedAt, nowMs);
        latestFetchedAt = Math.max(latestFetchedAt, nowMs);
      } else if (cached && cached.candles.length >= requiredCandles) {
        candleBySymbol.set(asset.symbol, cached.candles);
        cacheHits += 1;
      } else {
        failedSymbols.push(asset.symbol);
      }
    } catch {
      if (cached && cached.candles.length >= requiredCandles) {
        candleBySymbol.set(asset.symbol, cached.candles);
        cacheHits += 1;
      } else {
        failedSymbols.push(asset.symbol);
      }
    }
  }

  // If zero real symbols loaded, surface a clear error instead of masquerading as market data
  if (candleBySymbol.size === 0) {
    const err: Error & { statusCode?: number; code?: string } = new Error(
      skippedReason || 'Unable to load live Binance Futures candles right now. Try again or switch to Demo mode.',
    );
    err.statusCode = 503;
    err.code = rateLimitAborted ? 'BNF_RATE_LIMITED_OR_BLOCKED' : 'BNF_LIVE_UNAVAILABLE';
    throw err;
  }

  const candidates = BNF_CRYPTO_UNIVERSE
    .filter((asset) => candleBySymbol.has(asset.symbol))
    .map((asset) => {
      const candles = candleBySymbol.get(asset.symbol)!;
      const volTier: BnfVolatilityTier = q.volOverride === 'auto' ? asset.volatilityTier : q.volOverride;
      const ticker = options.getTickerMeta?.(asset.symbol) || null;

      const dev = computeBnfDeviation(candles, {
        maPeriod: q.maPeriod,
        baseThresholdPct: q.baseThresholdPct,
        marketRegime: q.marketRegime,
        volatilityTier: volTier,
        useRegimeAdjustments: q.useRegimeAdjustments,
        minRvol: q.minRvol,
        minLowerWickPct: q.minLowerWickPct,
        slBufferPct: q.slBufferPct,
        exitTargetDeviationPct: q.exitTargetDevPct,
        mode: 'completed',
        side: 'LONG',
      });

      const exit = computeBnfMaExit(candles, 'LONG', {
        maPeriod: q.maPeriod,
        targetDeviationPct: q.exitTargetDevPct === 0 ? -1.0 : q.exitTargetDevPct,
        mode: 'completed',
      });

      const evalIdx = Math.max(0, candles.length - 2);
      const prevIdx = Math.max(0, evalIdx - 1);
      const prevClose = candles[prevIdx]?.close || 0;
      const lastClose = candles[evalIdx]?.close || dev.price;
      const derivedChangePct = prevClose > 0 ? ((lastClose - prevClose) / prevClose) * 100 : 0;
      const dayChangePct = Number.isFinite(ticker?.changePct) ? Number(ticker!.changePct) : Number(derivedChangePct.toFixed(2));
      const derivedQuoteVol = (candles[evalIdx]?.volume || 0) * lastClose;
      const volume24h = Number.isFinite(ticker?.volume24h) && (ticker!.volume24h || 0) > 0
        ? Number(ticker!.volume24h)
        : Math.round(derivedQuoteVol);

      return {
        symbol: asset.symbol,
        name: asset.name,
        market: 'Crypto Futures' as const,
        sector: asset.sector,
        volatilityTier: volTier,
        assetDefaultVolatilityTier: asset.volatilityTier,
        volume24h,
        dayChangePct,
        ...dev,
        exitAssessment: exit,
        recentCandles: candles.slice(-30),
      };
    });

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
    { leaderSurgePct: q.leaderSurgePct },
  );

  const updatedAt = latestFetchedAt || nowMs;
  return {
    summary: {
      totalScanned: candidates.length,
      universeSize: BNF_CRYPTO_UNIVERSE.length,
      exhaustionReadyCount: candidates.filter((c) => c.stage === 'EXHAUSTION_READY').length,
      oversoldWaitCount: candidates.filter((c) => c.stage === 'OVERSOLD_WAIT').length,
      approachingCount: candidates.filter((c) => c.stage === 'APPROACHING').length,
      sectorLaggardCount: sectorGroups.reduce((acc, g) => acc + g.laggards.length, 0),
      activeSurgeSectors: sectorGroups.filter((g) => g.leaderSurgeActive).length,
      maPeriod: q.maPeriod,
      timeframe: q.timeframe,
      marketRegime: q.marketRegime,
      baseThresholdPct: q.baseThresholdPct,
      updatedAt,
      oldestCandleFetchAt: oldestFetchedAt,
      dataOrigin: 'market' as const,
      sourceMode: 'live' as const,
      cached: restRequestsMade === 0 && (cacheHits > 0 || ramHits > 0),
      restRequestsMade,
      cacheHits,
      ramHits,
      failedSymbols,
      rateLimitWeightUsed: maxObservedWeight,
      warning: skippedReason,
    },
    candidates,
    sectorGroups,
  };
}
