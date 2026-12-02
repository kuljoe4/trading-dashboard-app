import {
  collectReservedStaticSymbols,
  strategyOwnsStaticSymbol,
  buildEffectiveExcludedSymbols,
} from './strategyConfig';
import { MarketFeedService } from './market_feed.service';
import { MomentumScannerService } from './momentum_scanner.service';
import { ExecutionService } from './execution.service';
import { SessionConfig } from '../models/SessionConfig';

describe('Static Watchlist Precedence', () => {
  it('collects static symbols across enabled strategies and excludes them from dynamic strategies only', () => {
    const dynamicBase: Partial<SessionConfig> = {
      strategy_label: 'Global Discovery',
      symbols: [],
      global_scanner_enabled: true,
    };
    const staticVariant: Partial<SessionConfig> = {
      strategy_label: 'DJT 5 9 ema MACD 5m',
      symbols: ['djtusdt', 'SOLUSDT'],
      global_scanner_enabled: false,
    };
    const disabledVariant: any = {
      enabled: false,
      strategy_label: 'Disabled Static',
      symbols: ['XRPUSDT'],
    };
    const coStaticVariant: Partial<SessionConfig> = {
      strategy_label: 'Second DJT Static',
      symbols: ['DJTUSDT'],
      global_scanner_enabled: false,
    };

    const reserved = collectReservedStaticSymbols([
      dynamicBase as any,
      staticVariant as any,
      disabledVariant,
      coStaticVariant as any,
    ]);

    expect(Array.from(reserved).sort()).toEqual(['DJTUSDT', 'SOLUSDT']);
    expect(reserved.has('XRPUSDT')).toBe(false);

    expect(strategyOwnsStaticSymbol(staticVariant, 'DJTUSDT')).toBe(true);
    expect(strategyOwnsStaticSymbol(coStaticVariant, 'DJTUSDT')).toBe(true);
    expect(strategyOwnsStaticSymbol(dynamicBase, 'DJTUSDT')).toBe(false);

    // Dynamic strategy gets static-watchlist symbols added to its exclusions
    const dynExcluded = buildEffectiveExcludedSymbols(dynamicBase, ['BTCUSDT'], reserved);
    expect(dynExcluded).toEqual(expect.arrayContaining(['BTCUSDT', 'DJTUSDT', 'SOLUSDT']));

    // Static strategies do not get blocked from scanning their own pinned symbols
    const staticExcluded = buildEffectiveExcludedSymbols(staticVariant, ['BTCUSDT'], reserved);
    expect(staticExcluded).toEqual(['BTCUSDT']);

    // Dynamic strategy with an explicit enabled single_symbol_config still owns that symbol
    const dynWithSingle = {
      ...dynamicBase,
      single_symbol_configs: [{ symbol: 'SOLUSDT', enabled: true }],
    };
    const dynWithSingleExcluded = buildEffectiveExcludedSymbols(dynWithSingle, [], reserved);
    expect(dynWithSingleExcluded).toContain('DJTUSDT');
    expect(dynWithSingleExcluded).not.toContain('SOLUSDT');
  });

  it('prevents dynamic MomentumScannerService discovery from picking static-reserved symbols while static strategy still scans them', () => {
    const now = Date.now();
    const makeCandles = (base: number) =>
      Array.from({ length: 25 }, (_, i) => ({
        time: now - (25 - i) * 60_000,
        open: base,
        high: base * 1.01,
        low: base * 0.995,
        close: i === 24 ? base * 1.03 : base,
        volume: 1000,
        isClosed: i < 24,
      }));

    const klineStore: any = {
      getCandles: jest.fn((sym: string) => makeCandles(sym === 'DJTUSDT' ? 4.6 : 100)),
      getRawCandles: jest.fn((sym: string) => makeCandles(sym === 'DJTUSDT' ? 4.6 : 100)),
    };
    const tickerCache: any = {
      getLatestTickers: jest.fn(() => [
        { symbol: 'DJTUSDT', price: 4.8, open_24h: 4.5, volume_24h: 90_000_000 },
        { symbol: 'ETHUSDT', price: 3200, open_24h: 3100, volume_24h: 80_000_000 },
      ]),
      getPrice: jest.fn((sym: string) => (sym === 'DJTUSDT' ? 4.8 : 3200)),
      getTicker: jest.fn((sym: string) => (sym === 'DJTUSDT'
        ? { symbol: 'DJTUSDT', price: 4.8, open_24h: 4.5, volume_24h: 90_000_000 }
        : { symbol: 'ETHUSDT', price: 3200, open_24h: 3100, volume_24h: 80_000_000 })),
      getVolume: jest.fn(() => 90_000_000),
      topByVolume: jest.fn((_limit: number, excluded: string[] = []) => {
        const ex = new Set(excluded);
        return [
          { symbol: 'DJTUSDT', price: 4.8, volume_24h: 90_000_000 },
          { symbol: 'ETHUSDT', price: 3200, volume_24h: 80_000_000 },
        ].filter((t) => !ex.has(t.symbol));
      }),
    };
    const marketFeed: any = {
      getSymbolFilters: jest.fn(() => ({ tickSize: 0.001, stepSize: 0.1, minNotional: 5 })),
      resolveInterval: jest.fn((tf: string) => tf || '1m'),
    };

    const scanner = new MomentumScannerService(klineStore, tickerCache, marketFeed);

    const dynamicCfg: any = {
      strategy_label: 'Global Vol Scanner',
      global_scanner_enabled: true,
      symbols: [],
      discovery_mode: 'volume',
      watchlist_size: 10,
      scan_interval: '1m',
      scan_lookback: 1,
      scan_pct_threshold: 0.5,
      entry_side: 'both',
      sl_type: 'pct',
      sl_distance_pct: 1,
      sl_max_pct: 5,
      tp_ratio: 2,
    };
    const staticCfg: any = {
      ...dynamicCfg,
      strategy_label: 'DJT Static',
      global_scanner_enabled: false,
      symbols: ['DJTUSDT'],
    };

    const reserved = collectReservedStaticSymbols([dynamicCfg, staticCfg]);
    const dynOpps = scanner.scan(dynamicCfg, buildEffectiveExcludedSymbols(dynamicCfg, [], reserved));
    const staticOpps = scanner.scan(staticCfg, buildEffectiveExcludedSymbols(staticCfg, [], reserved));

    expect(dynOpps.map((o) => o.symbol)).toEqual(['ETHUSDT']);
    expect(staticOpps.map((o) => o.symbol)).toEqual(['DJTUSDT']);
  });

  it('excludes static-watchlist symbols from dynamic discovery inside MarketFeedService.executeWatchlistUpdate', async () => {
    const tickerCache: any = {
      getLatestTickers: jest.fn(() => [
        { symbol: 'DJTUSDT', price: 4.8, open_24h: 4.5, volume_24h: 90_000_000 },
        { symbol: 'ETHUSDT', price: 3200, open_24h: 3100, volume_24h: 80_000_000 },
      ]),
      topByVolume: jest.fn(async (_limit: number, excluded: string[] = []) => {
        const ex = new Set(excluded);
        return [
          { symbol: 'DJTUSDT', price: 4.8, volume_24h: 90_000_000 },
          { symbol: 'ETHUSDT', price: 3200, volume_24h: 80_000_000 },
        ].filter((t) => !ex.has(t.symbol));
      }),
    };
    const klineStore: any = {
      getCandles: jest.fn(() => []),
      getRawCandles: jest.fn(() => []),
      getNativeCandleCount: jest.fn(() => 25),
      pruneUnmonitored: jest.fn(),
    };
    const sessionState: any = {
      activeTrades: [],
      paused: false,
      hibernating: false,
      isGated: jest.fn(() => false),
      isStrategyPaused: jest.fn(() => false),
      strategyGateStates: new Map(),
    };
    const signalEngine: any = {
      getRequiredWarmup: jest.fn(() => 20),
      getRequiredWarmupForInterval: jest.fn(() => 20),
    };
    const monitoringService: any = {};
    const eventEmitter: any = { emit: jest.fn() };

    const feed = new MarketFeedService(
      tickerCache,
      klineStore,
      sessionState,
      signalEngine,
      monitoringService,
      eventEmitter,
      undefined as any,
      {} as any,
    );
    jest.spyOn(feed, 'getSymbolFilters').mockImplementation((sym: string) =>
      sym === 'DJTUSDT' || sym === 'ETHUSDT' ? ({ tickSize: 0.001, stepSize: 0.1 } as any) : undefined,
    );
    jest.spyOn(feed as any, 'rebuildCombinedKlineStream').mockResolvedValue(undefined);
    jest.spyOn(feed as any, 'backfillKlines').mockResolvedValue(undefined);
    jest.spyOn(feed as any, 'refreshExchangeInfoIfMissing').mockImplementation(() => {});

    const cfg: any = {
      strategy_label: 'Base Dynamic',
      global_scanner_enabled: true,
      symbols: [],
      discovery_mode: 'volume',
      watchlist_size: 5,
      scan_interval: '5m',
      strategy_variants: [
        {
          enabled: true,
          strategy_label: 'DJT Static',
          global_scanner_enabled: false,
          symbols: ['DJTUSDT'],
          scan_interval: '1h',
        },
      ],
    };

    await (feed as any).executeWatchlistUpdate(cfg);

    // topByVolume for dynamic base must receive DJTUSDT in combinedExcluded
    expect(tickerCache.topByVolume).toHaveBeenCalled();
    const excludedArg = tickerCache.topByVolume.mock.calls[0][1];
    expect(excludedArg).toContain('DJTUSDT');

    // Static variant still gets DJTUSDT on its own 1h interval, while dynamic base gets ETHUSDT on 5m
    const watchlist: Map<string, Set<string>> = (feed as any).activeWatchlist;
    expect(watchlist.get('DJTUSDT')).toEqual(new Set(['1h']));
    expect(watchlist.get('ETHUSDT')).toEqual(new Set(['5m']));
  });

  it('blocks dynamic strategy entries in ExecutionService.processEntries when symbol is reserved by a static watchlist', async () => {
    const signalEngine: any = { checkEntry: jest.fn() };
    const riskEngine: any = { calculatePosition: jest.fn() };
    const positionTracker: any = {
      hasSymbol: jest.fn(() => false),
      activeList: jest.fn(() => []),
    };
    const sessionState: any = {
      getBalance: jest.fn(() => 1000),
      isBanned: jest.fn(() => false),
      isGeoBlocked: jest.fn(() => false),
      entryInProgress: false,
      realTimePositions: new Map(),
      paused: false,
      isStrategyPaused: jest.fn(() => false),
      strategyGateStates: new Map(),
    };
    const monitoringService: any = { setLoopStage: jest.fn() };

    const exec = new ExecutionService(
      {} as any,
      {} as any,
      signalEngine,
      riskEngine,
      positionTracker,
      {} as any,
      sessionState,
      {} as any,
      {} as any,
      monitoringService,
      {} as any,
      { emit: jest.fn() } as any,
      {} as any,
      {} as any,
    );

    const dynamicCfg: any = {
      strategy_label: 'Global Discovery',
      paper_mode: true,
      trading_mode: 'paper',
      symbols: [],
      global_scanner_enabled: true,
    };

    await exec.processEntries(
      [{ symbol: 'DJTUSDT', direction: 'LONG', price: 4.7, momentum: 2.1 }],
      dynamicCfg,
      'Global Discovery',
      undefined,
      undefined,
      new Set(['DJTUSDT']),
    );

    // Entry must be skipped before signalEngine / riskEngine are even evaluated
    expect(signalEngine.checkEntry).not.toHaveBeenCalled();
    expect(riskEngine.calculatePosition).not.toHaveBeenCalled();
  });
});
