import { MomentumScannerService } from './momentum_scanner.service';
import { KlineStoreService, Candle } from './kline_store.service';
import { TickerCacheService } from './ticker_cache.service';
import { MarketFeedService } from './market_feed.service';
import { SessionConfig } from '../models/SessionConfig';
import { computeMacdSeries, detectMacdDivConvPattern } from './macd_divergence';

/**
 * Generates a realistic OHLC candle series with a confirmed Bullish Regular Divergence:
 * Pivot 1 low drops sharply, rallies above baseline, then Pivot 2 makes a LOWER price low
 * on gentler downward momentum so MACD makes a HIGHER low (bullish reversal).
 * The final forming candle dips slightly so raw short-term momentum is negative,
 * proving pattern-direction following sets direction='LONG' instead of 'SHORT'.
 */
function buildBullishRegularDivergenceCandles(basePrice = 100, startTs = 1700000000000): Candle[] {
  const stepMs = 15 * 60 * 1000;
  // Carefully crafted closes (90 closed + 1 forming = 91 bars)
  const closes: number[] = [];
  // 0..34: gentle uptrend / base so MACD warms cleanly above zero
  for (let i = 0; i < 35; i++) {
    closes.push(basePrice + i * 0.25);
  }
  // 35..46: sharp selloff to Pivot 1 low (index 46)
  for (let i = 0; i < 12; i++) {
    closes.push(closes[closes.length - 1] - 1.35);
  }
  const p1Price = closes[closes.length - 1];
  // 47..60: strong bounce above zero line so MACD resets higher
  for (let i = 0; i < 14; i++) {
    closes.push(closes[closes.length - 1] + 0.95);
  }
  // 61..78: slower grind down to Pivot 2 slightly LOWER than P1 (lower low in price, higher low in MACD)
  const targetP2 = p1Price - 1.2;
  const startGrind = closes[closes.length - 1];
  const grindSteps = 18;
  for (let i = 1; i <= grindSteps; i++) {
    closes.push(startGrind + ((targetP2 - startGrind) * i) / grindSteps);
  }
  // 79..86: rebound right wing (confirms Pivot 2 with pivotWindow=3 and rising histogram)
  for (let i = 0; i < 8; i++) {
    closes.push(closes[closes.length - 1] + 0.45);
  }
  // 87 (forming candle): slight dip so 1-bar momentum is negative (< 0)
  closes.push(closes[closes.length - 1] - 0.12);

  return closes.map((close, idx) => {
    const prev = idx > 0 ? closes[idx - 1] : close;
    const high = Math.max(prev, close) + 0.15;
    const low = Math.min(prev, close) - 0.15;
    return {
      time: startTs + idx * stepMs,
      open: prev,
      high,
      low,
      close,
      volume: 1000 + idx * 10,
    };
  });
}

/**
 * Mirror series for Bearish Regular Divergence:
 * Pivot 1 rallies sharply, pulls back, Pivot 2 makes a HIGHER price high on weaker momentum (lower MACD high).
 * Final forming candle ticks up slightly so 1-bar momentum is positive (> 0),
 * proving pattern-direction following sets direction='SHORT'.
 */
function buildBearishRegularDivergenceCandles(basePrice = 100, startTs = 1700000000000): Candle[] {
  const stepMs = 15 * 60 * 1000;
  const closes: number[] = [];
  for (let i = 0; i < 35; i++) {
    closes.push(basePrice - i * 0.2);
  }
  for (let i = 0; i < 12; i++) {
    closes.push(closes[closes.length - 1] + 1.35);
  }
  const p1Price = closes[closes.length - 1];
  for (let i = 0; i < 14; i++) {
    closes.push(closes[closes.length - 1] - 0.95);
  }
  const targetP2 = p1Price + 1.2;
  const startGrind = closes[closes.length - 1];
  const grindSteps = 18;
  for (let i = 1; i <= grindSteps; i++) {
    closes.push(startGrind + ((targetP2 - startGrind) * i) / grindSteps);
  }
  for (let i = 0; i < 8; i++) {
    closes.push(closes[closes.length - 1] - 0.45);
  }
  // Forming candle ticks UP slightly so raw 1-bar momentum > 0
  closes.push(closes[closes.length - 1] + 0.12);

  return closes.map((close, idx) => {
    const prev = idx > 0 ? closes[idx - 1] : close;
    const high = Math.max(prev, close) + 0.15;
    const low = Math.min(prev, close) - 0.15;
    return {
      time: startTs + idx * stepMs,
      open: prev,
      high,
      low,
      close,
      volume: 1000 + idx * 10,
    };
  });
}

function buildFlatCandles(basePrice = 50, count = 90, startTs = 1700000000000): Candle[] {
  const stepMs = 15 * 60 * 1000;
  const out: Candle[] = [];
  for (let i = 0; i < count; i++) {
    const close = basePrice + (i % 2 === 0 ? 0.01 : -0.01);
    out.push({
      time: startTs + i * stepMs,
      open: basePrice,
      high: close + 0.02,
      low: close - 0.02,
      close,
      volume: 500,
    });
  }
  return out;
}

describe('MACD Div/Conv Watchlist Ranking & Pattern Direction Following', () => {
  let klineStore: KlineStoreService;
  let tickerCache: TickerCacheService;
  let marketFeed: any;
  let scanner: MomentumScannerService;

  beforeEach(() => {
    klineStore = new KlineStoreService({} as any);
    tickerCache = new TickerCacheService();
    marketFeed = {
      getSymbolFilters: jest.fn(() => ({ tickSize: 0.01, stepSize: 0.01, minNotional: 5 })),
      resolveInterval: jest.fn((tf: string) => tf || '15m'),
    };
    scanner = new MomentumScannerService(klineStore, tickerCache, marketFeed as unknown as MarketFeedService);
  });

  function seedSymbol(symbol: string, candles: Candle[], volume24h: number) {
    const last = candles[candles.length - 1];
    const first = candles[0];
    (klineStore as any).klines.set(`${symbol}_15m`, candles);
    tickerCache.updateTicker(symbol, last.close, volume24h, first.close);
  }

  it('sanity-checks synthetic bullish & bearish regular divergence fixtures', () => {
    const bull = buildBullishRegularDivergenceCandles(100);
    const bullClosed = bull.slice(0, -1);
    const bullMacd = computeMacdSeries(bullClosed.map(c => c.close), 12, 26, 9);
    const bullPat = detectMacdDivConvPattern(bullClosed, bullMacd, { mode: 'regular', pivotWindow: 3, preferredSide: 'BOTH' });
    expect(bullPat).not.toBeNull();
    expect(bullPat?.direction).toBe('LONG');

    const bear = buildBearishRegularDivergenceCandles(100);
    const bearClosed = bear.slice(0, -1);
    const bearMacd = computeMacdSeries(bearClosed.map(c => c.close), 12, 26, 9);
    const bearPat = detectMacdDivConvPattern(bearClosed, bearMacd, { mode: 'regular', pivotWindow: 3, preferredSide: 'BOTH' });
    expect(bearPat).not.toBeNull();
    expect(bearPat?.direction).toBe('SHORT');
  });

  it('Dynamic Watchlist (discovery_mode=macd_div_conv) ranks by pattern score & follows pattern LONG/SHORT direction', () => {
    const bullCandles = buildBullishRegularDivergenceCandles(100);
    const bearCandles = buildBearishRegularDivergenceCandles(100);
    const flatCandles = buildFlatCandles(50);

    seedSymbol('BULLUSDT', bullCandles, 50_000_000);
    seedSymbol('BEARUSDT', bearCandles, 40_000_000);
    seedSymbol('FLATUSDT', flatCandles, 90_000_000); // Highest volume, but no MACD pattern

    const config: SessionConfig = {
      strategy_label: 'Dynamic MACD Div',
      global_scanner_enabled: true,
      discovery_mode: 'macd_div_conv',
      scan_interval: '15m',
      scan_lookback: 1,
      scan_pct_threshold: 2.0, // High velocity threshold — qualifying MACD patterns bypass this
      watchlist_size: 5,
      watchlist_offset: 0,
      entry_side: 'both',
      macd_watchlist_ranking_enabled: true,
      macd_watchlist_interval: '15m',
      macd_watchlist_mode: 'regular',
      macd_watchlist_min_score: 40,
      macd_watchlist_pivot_window: 3,
      macd_watchlist_follow_direction: true,
      sl_type: 'pct',
      sl_distance_pct: 1.0,
      tp_ratio: 2.0,
    } as SessionConfig;

    const opps = scanner.scan(config);
    const symbols = opps.map(o => o.symbol);

    // FLATUSDT has no pattern and must be excluded in macd_div_conv discovery mode
    expect(symbols).not.toContain('FLATUSDT');
    expect(symbols).toContain('BULLUSDT');
    expect(symbols).toContain('BEARUSDT');

    // Verify direction follows the ranked MACD pattern (NOT raw 1-bar momentum!)
    const bullOpp = opps.find(o => o.symbol === 'BULLUSDT')!;
    expect(bullOpp.momentum).toBeLessThan(0);
    expect(bullOpp.direction).toBe('LONG');
    expect(bullOpp.macd_pattern?.direction).toBe('LONG');

    const bearOpp = opps.find(o => o.symbol === 'BEARUSDT')!;
    expect(bearOpp.momentum).toBeGreaterThan(0);
    expect(bearOpp.direction).toBe('SHORT');
    expect(bearOpp.macd_pattern?.direction).toBe('SHORT');

    // Solo (#1) mode slices strictly to the top-ranked pattern
    const soloOpps = scanner.scan({ ...config, watchlist_size: 1, watchlist_offset: 0 });
    expect(soloOpps).toHaveLength(1);
    expect(soloOpps[0].symbol).toBe(opps[0].symbol);
  });

  it('Static Watchlist with macd_watchlist_ranking_enabled ranks pinned symbols by pattern and follows pattern direction', () => {
    const bullCandles = buildBullishRegularDivergenceCandles(100);
    const bearCandles = buildBearishRegularDivergenceCandles(100);
    const flatCandles = buildFlatCandles(50);

    seedSymbol('FLATUSDT', flatCandles, 90_000_000);
    seedSymbol('BULLUSDT', bullCandles, 50_000_000);
    seedSymbol('BEARUSDT', bearCandles, 40_000_000);

    const staticCfg: SessionConfig = {
      strategy_label: 'Static MACD Basket',
      global_scanner_enabled: false,
      symbols: ['FLATUSDT', 'BULLUSDT', 'BEARUSDT'],
      scan_interval: '15m',
      scan_lookback: 1,
      scan_pct_threshold: 0,
      entry_side: 'both',
      macd_watchlist_ranking_enabled: true,
      macd_watchlist_interval: '15m',
      macd_watchlist_mode: 'regular',
      macd_watchlist_min_score: 40,
      macd_watchlist_pivot_window: 3,
      macd_watchlist_follow_direction: true,
      macd_watchlist_require_pattern: false,
      sl_type: 'pct',
      sl_distance_pct: 1.0,
      tp_ratio: 2.0,
    } as SessionConfig;

    const opps = scanner.scan(staticCfg);
    expect(opps).toHaveLength(3);
    // Pattern-matched pinned symbols are ranked BEFORE non-pattern FLATUSDT
    expect(opps[2].symbol).toBe('FLATUSDT');
    expect(opps[0].macd_pattern).toBeDefined();
    expect(opps[1].macd_pattern).toBeDefined();

    // Directions follow each pinned symbol's detected MACD pattern
    expect(opps.find(o => o.symbol === 'BULLUSDT')?.direction).toBe('LONG');
    expect(opps.find(o => o.symbol === 'BEARUSDT')?.direction).toBe('SHORT');

    // When macd_watchlist_require_pattern is true on Static watchlist, non-pattern symbols are gated out
    const gatedOpps = scanner.scan({ ...staticCfg, macd_watchlist_require_pattern: true });
    expect(gatedOpps.map(o => o.symbol)).not.toContain('FLATUSDT');
    expect(gatedOpps).toHaveLength(2);

    // Respects entry_side='long' constraint even when pattern direction following is enabled
    const longOnlyOpps = scanner.scan({ ...staticCfg, entry_side: 'long', macd_watchlist_require_pattern: true });
    expect(longOnlyOpps.map(o => o.symbol)).toEqual(['BULLUSDT']);
    expect(longOnlyOpps[0].direction).toBe('LONG');
  });

  it('MarketFeedService.collectStrategyMtfIntervals subscribes to macd_watchlist_interval for dynamic and static MACD watchlists', () => {
    const mf = new MarketFeedService(
      tickerCache,
      klineStore,
      {} as any,
      { resolveSignalParam: jest.fn() } as any,
      {} as any,
      {} as any,
      undefined as any,
      {} as any,
    );

    const dynamicTfs: Set<string> = (mf as any).collectStrategyMtfIntervals({
      discovery_mode: 'macd_div_conv',
      scan_interval: '5m',
      macd_watchlist_interval: '1h',
    } as SessionConfig);
    expect(dynamicTfs.has('1h')).toBe(true);

    const staticTfs: Set<string> = (mf as any).collectStrategyMtfIntervals({
      global_scanner_enabled: false,
      symbols: ['BTCUSDT'],
      scan_interval: '15m',
      macd_watchlist_ranking_enabled: true,
      macd_watchlist_interval: 'default',
    } as SessionConfig);
    expect(staticTfs.has('15m')).toBe(true);
  });
});
