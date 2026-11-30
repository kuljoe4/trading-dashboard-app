import { TradingSessionService } from './trading_session.service';
import { SessionStateService } from './session_state.service';
import { GatingService } from './gating.service';
import { SessionConfig } from '../models/SessionConfig';
import { ENGINE_EVENTS } from './events';

describe('TradingSessionService gating & scanner pause (max_trades_24h)', () => {
  let service: TradingSessionService;
  let sessionState: SessionStateService;
  let gatingService: GatingService;
  let mockTickerCache: any;
  let mockKlineStore: any;
  let mockSignalEngine: any;
  let mockRiskEngine: any;
  let mockPositionTracker: any;
  let mockOrderManager: any;
  let mockMarketFeed: any;
  let mockMomentumScanner: any;
  let mockMonitoringService: any;
  let mockAnalyticsService: any;
  let mockExecutionService: any;
  let mockSessionLifecycle: any;
  let mockBroadcastService: any;
  let mockVariantAnalytics: any;
  let mockEngineBroadcaster: any;
  let mockMaintenanceService: any;
  let mockAuditLog: any;
  let mockEventEmitter: any;

  beforeEach(() => {
    sessionState = new SessionStateService();

    mockTickerCache = { getPrice: jest.fn().mockReturnValue(10), getAllSymbols: jest.fn().mockReturnValue([]) };
    mockKlineStore = { getRawCandles: jest.fn().mockReturnValue([]), getCandles: jest.fn().mockReturnValue([]) };
    mockSignalEngine = {
      checkEntry: jest.fn().mockReturnValue({ allFired: false, firedSignals: [], signals: {} }),
    };
    mockRiskEngine = {
      canEnter: jest.fn().mockReturnValue({ canEnter: true, reason: 'OK' }),
      getAdaptiveRiskConfig: jest.fn().mockReturnValue({ isTightened: false }),
    };
    mockPositionTracker = {
      activeCount: jest.fn().mockReturnValue(0),
      activeList: jest.fn().mockReturnValue([]),
      totalRisk: jest.fn().mockReturnValue(0),
      enteringCount: jest.fn().mockReturnValue(0),
    };
    mockOrderManager = {
      resolveInterval: jest.fn((v) => v || '5m'),
    };
    mockMarketFeed = {
      getWatchlist: jest.fn().mockReturnValue(['EVAAUSDT', 'EULUSDT']),
      getWatchlistForStrategy: jest.fn().mockReturnValue(['EVAAUSDT', 'EULUSDT']),
      shouldScanStrategy: jest.fn().mockReturnValue(true),
    };
    mockMomentumScanner = {
      scan: jest.fn().mockResolvedValue([
        { symbol: 'EVAAUSDT', direction: 'short', score: 95, pct: -3.5 },
        { symbol: 'EULUSDT', direction: 'short', score: 85, pct: -2.1 },
      ]),
    };
    mockMonitoringService = { setLoopStage: jest.fn(), recordLoopTiming: jest.fn() };
    mockAnalyticsService = {};
    mockExecutionService = {
      checkExits: jest.fn().mockResolvedValue(undefined),
      processEntries: jest.fn().mockResolvedValue(undefined),
    };
    mockSessionLifecycle = {};
    mockBroadcastService = { broadcast: jest.fn() };
    mockVariantAnalytics = {};
    mockEngineBroadcaster = {
      setLastRiskResult: jest.fn(),
      serializeStrategyGateStates: jest.fn(() => {
        const res: Record<string, any> = {};
        for (const [k, v] of sessionState.strategyGateStates.entries()) {
          res[k] = { ...v };
        }
        return res;
      }),
      broadcastTick: jest.fn(),
    };
    mockMaintenanceService = {};
    mockAuditLog = {};
    mockEventEmitter = { emit: jest.fn() };

    gatingService = new GatingService(
      sessionState,
      mockMomentumScanner,
      mockMarketFeed,
      mockKlineStore,
      mockTickerCache,
      mockBroadcastService,
      mockEventEmitter,
    );

    service = new TradingSessionService(
      mockTickerCache,
      mockKlineStore,
      mockSignalEngine,
      mockRiskEngine,
      mockPositionTracker,
      mockOrderManager,
      mockMarketFeed,
      mockMomentumScanner,
      mockMonitoringService,
      mockAnalyticsService,
      mockExecutionService,
      mockSessionLifecycle,
      mockBroadcastService,
      sessionState,
      mockVariantAnalytics,
      mockEngineBroadcaster,
      gatingService,
      mockMaintenanceService,
      mockAuditLog,
      mockEventEmitter,
    );
  });

  it('emits WATCHLIST_NEEDS_UPDATE and broadcasts gate when a variant enters max_trades_24h', async () => {
    const config = Object.assign(new SessionConfig(), {
      strategy_label: 'Base Strategy',
      scan_interval: '5m',
      strategy_variants: [
        { strategy_label: 'EMA14 5m 3R', enabled: true, max_trades_per_24h: 12 },
      ],
    });
    sessionState.reset(config);
    (service as any).config = config;
    (service as any).running = true;

    const nextSlotTs = Date.now() + 12 * 3600 * 1000;
    mockRiskEngine.canEnter.mockImplementation((_active: any, _closed: any, _bal: number, _sym: string, sc: SessionConfig) => {
      if (sc?.strategy_label === 'EMA14 5m 3R') {
        return {
          canEnter: false,
          reason: 'Rolling 24h limit reached (12/12). Next slot in ~12.0h.',
          nextSlotTs,
        };
      }
      return { canEnter: true, reason: 'OK' };
    });

    await (service as any).refreshRiskGating();

    const variantGate = sessionState.strategyGateStates.get('EMA14 5m 3R');
    expect(variantGate?.gateState).toBe('max_trades_24h');
    expect(variantGate?.nextSlotTs).toBe(nextSlotTs);
    expect(typeof variantGate?.updatedAt).toBe('number');

    // Watchlist must be notified so gated variant kline subscriptions can be released
    expect(mockEventEmitter.emit).toHaveBeenCalledWith(ENGINE_EVENTS.WATCHLIST_NEEDS_UPDATE, config);

    // Gate broadcast must carry strategy_gate_states for the UI
    expect(mockBroadcastService.broadcast).toHaveBeenCalledWith(
      'gate',
      expect.objectContaining({
        strategy_gate_states: expect.objectContaining({
          'EMA14 5m 3R': expect.objectContaining({ gateState: 'max_trades_24h' }),
        }),
      }),
    );
  });

  it('halts scanning in uiPulseLoop and clears stale opportunities for max_trades_24h gated variants', async () => {
    const config = Object.assign(new SessionConfig(), {
      strategy_label: 'Base Strategy',
      scan_interval: '5m',
      allow_knife_when_gated: false,
      strategy_variants: [
        { strategy_label: 'EMA14 5m 3R', enabled: true, allow_knife_when_gated: false },
      ],
    });
    sessionState.reset(config);
    sessionState.listenerCount = 1;
    sessionState.dashboardCount = 1;
    (service as any).config = config;
    (service as any).running = true;
    sessionState.strategyGateStates.set('Base Strategy', { gateState: null, gateReason: null });
    sessionState.strategyGateStates.set('EMA14 5m 3R', {
      gateState: 'max_trades_24h',
      gateReason: 'Rolling 24h limit reached (12/12)',
    });

    // Seed stale opportunities for the gated variant
    (service as any).lastVariantScannerResults = [
      { strategy_label: 'Base Strategy', opportunities: [{ symbol: 'BTCUSDT', direction: 'long', pct: 1.5 }] },
      { strategy_label: 'EMA14 5m 3R', opportunities: [{ symbol: 'EVAAUSDT', direction: 'short', pct: -3.5 }] },
    ];
    (service as any).lastScannerResults = [{ symbol: 'BTCUSDT', direction: 'long', pct: 1.5 }];

    await (service as any).uiPulseLoop();

    // Gated variant's stale opportunities must be cleared and NOT re-evaluated
    const variantEntry = (service as any).lastVariantScannerResults.find((v: any) => v.strategy_label === 'EMA14 5m 3R');
    expect(variantEntry.opportunities).toEqual([]);
    const evaluatedSymbols = mockSignalEngine.checkEntry.mock.calls.map((c: any[]) => c[0]);
    expect(evaluatedSymbols).not.toContain('EVAAUSDT');
    expect(evaluatedSymbols).toContain('BTCUSDT');
  });

  it('treats max_trades_24h as scan-gated unless allow_knife_when_gated bypass is active with 0 knife trades', () => {
    const sc = Object.assign(new SessionConfig(), {
      strategy_label: 'EMA14 5m 3R',
      allow_knife_when_gated: false,
    });
    sessionState.reset(sc);
    sessionState.strategyGateStates.set('EMA14 5m 3R', {
      gateState: 'max_trades_24h',
      gateReason: 'Rolling 24h limit reached (12/12)',
    });

    expect((service as any).isStrategyGatedForScan(sc, 'EMA14 5m 3R', 0)).toBe(true);

    // With allow_knife_when_gated=true and 0 active knife trades, scan remains allowed for knife catch
    sc.allow_knife_when_gated = true;
    expect((service as any).isStrategyGatedForScan(sc, 'EMA14 5m 3R', 0)).toBe(false);
    // Once a knife trade is already open, scan is gated again
    expect((service as any).isStrategyGatedForScan(sc, 'EMA14 5m 3R', 1)).toBe(true);
  });

  it('resolves all NestJS constructor paramtypes without circular-import undefined dependencies', () => {
    // Regression guard against CommonJS circular import causing NestJS:
    // "Nest can't resolve dependencies of the MarketFeedService (..., ?, ...)"
    require('reflect-metadata');
    const { MarketFeedService } = require('./market_feed.service');
    const { ExecutionService } = require('./execution.service');
    const { EngineBroadcasterService } = require('./engine-broadcaster.service');

    for (const ServiceClass of [
      MarketFeedService,
      GatingService,
      SessionStateService,
      ExecutionService,
      EngineBroadcasterService,
      TradingSessionService,
    ]) {
      const paramTypes: any[] = Reflect.getMetadata('design:paramtypes', ServiceClass) || [];
      expect(paramTypes.length).toBeGreaterThan(0);
      paramTypes.forEach((pt, idx) => {
        expect({ service: ServiceClass.name, index: idx, type: pt }).not.toEqual(
          expect.objectContaining({ type: undefined }),
        );
      });
    }
  });
});
