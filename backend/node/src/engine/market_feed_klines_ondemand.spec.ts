import { EventEmitter2 } from '@nestjs/event-emitter';
import { MarketFeedService } from './market_feed.service';

describe('MarketFeedService.getCandlesOnDemand - Historical Scroll-Back Pagination & Efficiency', () => {
  const stepMs = 15 * 60 * 1000;
  const makeCandles = (startMs: number, count: number) =>
    Array.from({ length: count }, (_, i) => ({
      time: startMs + i * stepMs,
      open: 100 + i * 0.1,
      high: 101 + i * 0.1,
      low: 99 + i * 0.1,
      close: 100.5 + i * 0.1,
      volume: 1000,
    }));

  const makeExchangeRaw = (startMs: number, count: number) =>
    Array.from({ length: count }, (_, i) => [
      startMs + i * stepMs,
      String(100 + i * 0.1),
      String(101 + i * 0.1),
      String(99 + i * 0.1),
      String(100.5 + i * 0.1),
      '10',
      startMs + (i + 1) * stepMs - 1,
      '1000',
    ]);

  function createService(opts: {
    ramCandles?: any[];
    dbRows?: any[];
    isBanned?: boolean;
    exchangeRows?: any[][];
    exchangeOk?: boolean;
  }) {
    const genericRequest = jest.fn().mockResolvedValue({
      ok: opts.exchangeOk !== undefined ? opts.exchangeOk : true,
      json: jest.fn().mockResolvedValue(opts.exchangeRows ?? []),
    });

    const queryHistoricalFromDb = jest.fn().mockResolvedValue(opts.dbRows ?? []);
    const klineStore = {
      parseIntervalToMs: jest.fn(() => stepMs),
      getRawCandles: jest.fn(() => opts.ramCandles ?? []),
      queryHistoricalFromDb,
      loadFromDb: jest.fn().mockResolvedValue(0),
      seedFromRest: jest.fn().mockResolvedValue(undefined),
    };

    const service = new MarketFeedService(
      { getLatestTickers: jest.fn(() => []), getCacheSize: jest.fn(() => 0) } as any,
      klineStore as any,
      {
        isBanned: jest.fn(() => Boolean(opts.isBanned)),
        config: {},
        activeTrades: [],
      } as any,
      { getRequiredWarmup: jest.fn(() => 10) } as any,
      { incrementApiRequests: jest.fn() } as any,
      new EventEmitter2(),
      { genericRequest, proxyFetch: jest.fn() } as any,
      { findOne: jest.fn() } as any,
    );

    return { service, klineStore, genericRequest, queryHistoricalFromDb };
  }

  it('serves live RAM buffer with 0 API calls when endTime is omitted', async () => {
    const base = 1_700_000_000_000;
    const ram = makeCandles(base, 120);
    const { service, genericRequest } = createService({ ramCandles: ram });

    const res = await service.getCandlesOnDemand({ symbol: 'BTCUSDT', interval: '15m', limit: 120 });

    expect(res.source).toBe('cache');
    expect(res.candles).toHaveLength(120);
    expect(res.hasMore).toBe(true);
    expect(genericRequest).not.toHaveBeenCalled();
  });

  it('does NOT serve truncated RAM tail when user scrolls near earliest cached candle and fetches full history page instead', async () => {
    const base = 1_700_000_000_000;
    const ram = makeCandles(base, 120);
    // Request ends at ram[25].time; RAM only has 26 bars before endTime, far below limit=120
    const endTime = ram[25].time;
    const exchangeStart = endTime - 119 * stepMs;
    const exchangeRows = makeExchangeRaw(exchangeStart, 120);

    const { service, genericRequest, queryHistoricalFromDb } = createService({
      ramCandles: ram,
      dbRows: [],
      exchangeRows,
    });

    const res = await service.getCandlesOnDemand({
      symbol: 'BTCUSDT',
      interval: '15m',
      limit: 120,
      endTime,
    });

    expect(queryHistoricalFromDb).toHaveBeenCalledWith('BTCUSDT', '15m', 120, endTime, undefined);
    expect(genericRequest).toHaveBeenCalledTimes(1);
    expect(res.source).toBe('exchange');
    expect(res.candles).toHaveLength(120);
    expect(res.hasMore).toBe(true);

    // Repeating same historical page hits bounded backend LRU cache (still 1 exchange call total)
    const cachedRes = await service.getCandlesOnDemand({
      symbol: 'BTCUSDT',
      interval: '15m',
      limit: 120,
      endTime,
    });
    expect(genericRequest).toHaveBeenCalledTimes(1);
    expect(cachedRes.candles).toHaveLength(120);
  });

  it('serves contiguous historical windows from read-only DB without calling exchange or overwriting RAM', async () => {
    const base = 1_700_000_000_000;
    const ram = makeCandles(base, 120);
    const endTime = ram[0].time - 1;
    const dbStart = ram[0].time - 120 * stepMs;
    const dbRows = makeCandles(dbStart, 120);

    const { service, genericRequest, klineStore } = createService({
      ramCandles: ram,
      dbRows,
    });

    const res = await service.getCandlesOnDemand({
      symbol: 'ETHUSDT',
      interval: '15m',
      limit: 120,
      endTime,
    });

    expect(res.source).toBe('db');
    expect(res.candles).toHaveLength(120);
    expect(res.hasMore).toBe(true);
    expect(genericRequest).not.toHaveBeenCalled();
    expect(klineStore.loadFromDb).not.toHaveBeenCalled();
  });

  it('marks hasMore=false when exchange reaches listing start (< limit bars) and preserves rateLimited=true during ban', async () => {
    const base = 1_700_000_000_000;
    const shortExchange = makeExchangeRaw(base - 40 * stepMs, 35);
    const { service } = createService({ ramCandles: [], exchangeRows: shortExchange });

    const res = await service.getCandlesOnDemand({
      symbol: 'NEWUSDT',
      interval: '15m',
      limit: 150,
      endTime: base,
    });

    expect(res.source).toBe('exchange');
    expect(res.candles).toHaveLength(35);
    expect(res.hasMore).toBe(false);

    // During IP ban, never hit exchange and never falsely mark history exhausted
    const bannedSetup = createService({ ramCandles: [], dbRows: [], isBanned: true });
    const bannedRes = await bannedSetup.service.getCandlesOnDemand({
      symbol: 'BTCUSDT',
      interval: '15m',
      limit: 150,
      endTime: base,
    });
    expect(bannedSetup.genericRequest).not.toHaveBeenCalled();
    expect(bannedRes.rateLimited).toBe(true);
    expect(bannedRes.hasMore).toBe(true);
    expect(bannedRes.candles).toEqual([]);
  });

  it('does not cache failed non-OK HTTP exchange responses as empty history exhaustion', async () => {
    const base = 1_700_000_000_000;
    const { service, genericRequest } = createService({
      ramCandles: [],
      exchangeOk: false,
    });

    const res = await service.getCandlesOnDemand({
      symbol: 'SOLUSDT',
      interval: '15m',
      limit: 120,
      endTime: base,
    });

    expect(genericRequest).toHaveBeenCalledTimes(1);
    expect(res.hasMore).toBe(true);
    expect(res.candles).toEqual([]);

    // Subsequent call should be allowed to retry instead of hitting a poisoned cache entry
    await service.getCandlesOnDemand({
      symbol: 'SOLUSDT',
      interval: '15m',
      limit: 120,
      endTime: base,
    });
    expect(genericRequest).toHaveBeenCalledTimes(2);
  });
});
