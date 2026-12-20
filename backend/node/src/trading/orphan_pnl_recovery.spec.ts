import { OrderManagerService } from '../engine/orderManager';
import { OrderFilterService } from '../engine/order-filter.service';
import { SessionService } from './session.service';
import { SessionConfig } from '../models/SessionConfig';
import { EXIT_REASONS } from '../models/constants';

describe('Deployment / Restart Orphan PnL & Balance Sub-Event Recovery', () => {
  describe('OrderManagerService.recoverClosingContext', () => {
    it('recovers closing fills older than 5 minutes after entry_ts using cumQuote/executedQty and extracts realizedPnl & commission', async () => {
      const mockMarketFeed = { getSymbolFilters: jest.fn().mockReturnValue(null) } as any;
      const mockTradingSession = {
        isRateLimited: jest.fn().mockReturnValue(false),
        isBanned: jest.fn().mockReturnValue(false),
        isOrderRateLimited: jest.fn().mockReturnValue(false),
        binanceRateLimit: { used_1m: 0, limit: 2400 },
        updateRateLimit: jest.fn(),
        updateOrderRateLimits: jest.fn(),
        realTimePositions: new Map(),
        realTimeOrders: new Map(),
      } as any;

      const orderManager = new OrderManagerService(
        { checkEntry: jest.fn() } as any,
        mockMarketFeed,
        { getTicker: jest.fn(), getPrice: jest.fn() } as any,
        { incrementApiRequests: jest.fn() } as any,
        { getInFlightEntry: jest.fn(), setInFlight: jest.fn(), clearInFlight: jest.fn() } as any,
        mockTradingSession,
        { broadcast: jest.fn() } as any,
        { log: jest.fn() } as any,
        { emit: jest.fn() } as any,
        { findOne: jest.fn().mockResolvedValue({}), update: jest.fn().mockResolvedValue({}) } as any,
        new OrderFilterService(mockMarketFeed, { getTicker: jest.fn(), getPrice: jest.fn() } as any, { broadcast: jest.fn() } as any),
      );

      const entryTsMs = Date.now() - 5 * 3600 * 1000;
      const fillTsMs = Date.now() - 2 * 3600 * 1000; // 2 hours ago (> 5 minutes)

      const mockClient = {
        restAPI: {
          accountTradeList: jest.fn().mockResolvedValue({
            data: () => Promise.resolve([
              {
                symbol: 'CKBUSDT',
                orderId: '555666',
                side: 'SELL',
                price: '0.000916',
                qty: '9781',
                realizedPnl: '0.616203',
                commission: '0.0050',
                commissionAsset: 'USDT',
                time: fillTsMs,
              },
            ]),
          }),
          queryOrder: jest.fn().mockResolvedValue({
            data: () => Promise.resolve({
              orderId: '555666',
              symbol: 'CKBUSDT',
              status: 'FILLED',
              type: 'STOP_MARKET',
              stopPrice: '0.000916',
              cumQuote: '8.959396',
              executedQty: '9781',
              avgPrice: '0.000910', // deprecated fallback should NOT beat cumQuote/executedQty
              updateTime: fillTsMs,
            }),
          }),
        },
      } as any;

      orderManager.setBinanceClient(mockClient, false);

      const trade = {
        id: 'ckb-trade-1',
        symbol: 'CKBUSDT',
        direction: 'LONG',
        qty: 9781,
        entry_price: 0.000853,
        initial_sl: 0.000832,
        current_sl: 0.000916,
        sl_adjustments: [{ price: 0.000916, reason: 'TRAILING_STOP', timestamp: fillTsMs - 60000 }],
        entry_ts: new Date(entryTsMs),
        status: 'OPEN',
      } as any;

      const ctx = await orderManager.recoverClosingContext('CKBUSDT', trade, 0.0009);

      expect(ctx.verifiedExchangeFill).toBe(true);
      expect(ctx.price).toBeCloseTo(0.000916, 6);
      expect(ctx.realizedPnl).toBeCloseTo(0.616203, 6);
      expect(ctx.commission).toBeCloseTo(0.005, 6);
      expect(ctx.exitTime).toBe(fillTsMs);
      expect(ctx.reason).toBe(EXIT_REASONS.TRAILING_STOP);
    });
  });

  describe('SessionService.startSession deployment reconciliation', () => {
    const prevEncryptionKey = process.env.ENCRYPTION_KEY;

    beforeEach(() => {
      process.env.ENCRYPTION_KEY = 'test-encryption-key-for-reconciliation-spec';
    });

    afterEach(() => {
      if (prevEncryptionKey === undefined) {
        delete process.env.ENCRYPTION_KEY;
      } else {
        process.env.ENCRYPTION_KEY = prevEncryptionKey;
      }
    });

    it('recovers non-zero PnL, fees, exit_rr, BalanceHistory, and RECONCILIATION balance state for closed orphan in prior session', async () => {
      const config = new SessionConfig();
      config.trading_mode = 'live';
      config.paper_mode = false;
      config.live_starting_balance = 100;

      const preDeploySession = {
        id: 'session-pre-deploy',
        running: false,
        paperMode: false,
        tradingMode: 'live',
        balance: 100,
        totalPnl: 0,
        config,
      };
      const newSession = {
        id: 'session-new-deploy',
        running: false,
        paperMode: false,
        tradingMode: 'live',
        balance: 100,
        totalPnl: 0,
        config,
      };

      const mockSessionRepository = {
        findOne: jest.fn().mockImplementation((criteria: any) => {
          if (criteria?.where?.id === 'session-new-deploy') return Promise.resolve(newSession);
          if (criteria?.where?.id === 'session-pre-deploy') return Promise.resolve(preDeploySession);
          return Promise.resolve(null);
        }),
        update: jest.fn().mockResolvedValue({}),
        save: jest.fn().mockImplementation((s: any) => Promise.resolve(s)),
        create: jest.fn().mockImplementation((s: any) => ({ ...s, id: 'session-new-deploy' })),
      } as any;

      const ckbTrade = {
        id: 'ckb-orphan-1',
        symbol: 'CKBUSDT',
        direction: 'LONG',
        qty: 9781,
        entry_price: 0.000853,
        initial_sl: 0.000832,
        current_sl: 0.000916,
        max_rr_achieved: 2.98,
        min_rr_achieved: -0.06,
        realized_fee: 0.0048,
        funding_fee: 0,
        pnl: -0.0048,
        status: 'OPEN',
        is_reconciliation: false,
        sessionId: 'session-pre-deploy',
        entry_ts: new Date(Date.now() - 5 * 3600 * 1000),
      };

      const mockTradeRepository = {
        find: jest.fn().mockImplementation((criteria: any) => {
          if (criteria?.where?.status === 'OPEN') return Promise.resolve([ckbTrade]);
          return Promise.resolve([]);
        }),
        update: jest.fn().mockResolvedValue({}),
        save: jest.fn(),
        create: jest.fn(),
        createQueryBuilder: jest.fn().mockImplementation(() => {
          let queriedSid: string | undefined;
          const qb: any = {
            select: jest.fn().mockReturnThis(),
            leftJoin: jest.fn().mockReturnThis(),
            where: jest.fn((clause: string, params: any) => {
              if (params?.sessionId) queriedSid = params.sessionId;
              return qb;
            }),
            andWhere: jest.fn().mockReturnThis(),
            orderBy: jest.fn().mockReturnThis(),
            take: jest.fn().mockReturnThis(),
            getMany: jest.fn().mockResolvedValue([]),
            getRawOne: jest.fn(() => Promise.resolve({ sum: queriedSid === 'session-pre-deploy' ? '0.606403' : '0' })),
          };
          return qb;
        }),
      } as any;

      const mockSettingsRepository = {
        findOne: jest.fn().mockResolvedValue({
          id: 'default',
          live_balance: 100,
          binance_api_key: 'enc-key',
          binance_api_secret: 'enc-secret',
        }),
        update: jest.fn().mockResolvedValue({}),
      } as any;

      const mockLogRepository = {
        count: jest.fn().mockResolvedValue(0),
        insert: jest.fn().mockResolvedValue({}),
        find: jest.fn().mockResolvedValue([]),
      } as any;

      const mockBalanceHistoryRepository = {
        create: jest.fn((x: any) => x),
        save: jest.fn().mockResolvedValue({}),
      } as any;

      const sessionState: any = {
        balanceLive: 100.6112,
        lastUdsBalanceReason: null,
        lastUdsBalanceUpdate: 0,
        realTimeOrders: new Map(),
      };

      const mockTradingSessionService = {
        sessionState,
        startUds: jest.fn().mockResolvedValue(undefined),
        startBuffering: jest.fn(),
        initializeStopVerification: jest.fn(),
        replayBuffer: jest.fn().mockResolvedValue(undefined),
        setBinanceClient: jest.fn(),
        seedRealTimePosition: jest.fn(),
        fetchAllPositions: jest.fn().mockResolvedValue([]),
        start: jest.fn().mockResolvedValue({ status: 'started' }),
        stop: jest.fn(),
        setBalanceUpdateCallback: jest.fn(),
        setTradeUpdateCallback: jest.fn(),
        updateConfig: jest.fn(),
        getStatus: jest.fn().mockReturnValue({ running: true, activeTrades: [] }),
      } as any;

      const exitMs = Date.now() - 1800 * 1000;
      const mockOrderManager = {
        tickerCache: { getPrice: jest.fn().mockReturnValue(0.000916) },
        fetchPosition: jest.fn().mockResolvedValue({ symbol: 'CKBUSDT', positionAmt: '0' }),
        fetchOpenOrders: jest.fn().mockResolvedValue([]),
        fetchAllOpenOrders: jest.fn().mockResolvedValue([]),
        recoverClosingContext: jest.fn().mockResolvedValue({
          price: 0.000916,
          reason: EXIT_REASONS.TRAILING_STOP,
          realizedPnl: 0.616203,
          commission: 0.005,
          exitTime: exitMs,
          verifiedExchangeFill: true,
        }),
      } as any;

      const service = new SessionService(
        mockSessionRepository,
        mockTradeRepository,
        mockLogRepository,
        mockSettingsRepository,
        mockBalanceHistoryRepository,
        mockTradingSessionService,
        mockOrderManager,
        { fetchExchangeInfo: jest.fn().mockResolvedValue(undefined) } as any,
        { emit: jest.fn() } as any,
        {} as any,
        {} as any,
        { createClient: jest.fn().mockReturnValue({ restAPI: {} }) } as any,
        { log: jest.fn() } as any,
        { get: jest.fn().mockReturnValue('postgres://user:pass@localhost:5432/db') } as any,
      );

      await service.startSession(config, true, undefined, undefined, 'session-new-deploy');

      expect(mockTradeRepository.update).toHaveBeenCalledWith(
        'ckb-orphan-1',
        expect.objectContaining({
          status: 'CLOSED_SIGNAL',
          is_reconciliation: false,
          exit_price: 0.000916,
          realized_fee: 0.0098,
          pnl: 0.606403,
          exit_reason: EXIT_REASONS.TRAILING_STOP,
        }),
      );

      const updateArgs = mockTradeRepository.update.mock.calls[0][1];
      expect(updateArgs.exit_rr).toBeGreaterThan(2.9);

      expect(mockBalanceHistoryRepository.save).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'TRADE_CLOSE',
          sessionId: 'session-pre-deploy',
          tradeId: 'ckb-orphan-1',
          pnl: 0.606403,
        }),
      );

      expect(mockSessionRepository.update).toHaveBeenCalledWith('session-pre-deploy', { totalPnl: 0.606403 });
      expect(mockSettingsRepository.update).toHaveBeenCalledWith('default', { live_balance: 100.6112 });
      expect(sessionState.lastUdsBalanceReason).toBe('RECONCILIATION');
    });

    it('keeps pnl at 0 and CLOSED_ORPHANED when exchange fills cannot be verified in live mode', async () => {
      const config = new SessionConfig();
      config.trading_mode = 'live';
      config.paper_mode = false;
      config.live_starting_balance = 100;

      const session = {
        id: 'session-unverified',
        running: false,
        paperMode: false,
        tradingMode: 'live',
        balance: 100,
        totalPnl: 0,
        config,
      };

      const mockTradeRepository = {
        find: jest.fn().mockImplementation((criteria: any) => {
          if (criteria?.where?.status === 'OPEN') {
            return Promise.resolve([{
              id: 'unverified-trade-1',
              symbol: 'DOGEUSDT',
              direction: 'LONG',
              qty: 10,
              entry_price: 0.2,
              initial_sl: 0.19,
              current_sl: 0.19,
              realized_fee: 0.001,
              status: 'OPEN',
              sessionId: 'session-missing',
            }]);
          }
          return Promise.resolve([]);
        }),
        update: jest.fn().mockResolvedValue({}),
        createQueryBuilder: jest.fn().mockReturnValue({
          select: jest.fn().mockReturnThis(),
          leftJoin: jest.fn().mockReturnThis(),
          where: jest.fn().mockReturnThis(),
          andWhere: jest.fn().mockReturnThis(),
          orderBy: jest.fn().mockReturnThis(),
          take: jest.fn().mockReturnThis(),
          getMany: jest.fn().mockResolvedValue([]),
          getRawOne: jest.fn().mockResolvedValue({ sum: '0' }),
        }),
      } as any;

      const service = new SessionService(
        {
          findOne: jest.fn((c: any) => Promise.resolve(c?.where?.id === 'session-unverified' ? session : null)),
          update: jest.fn().mockResolvedValue({}),
          save: jest.fn().mockResolvedValue(session),
          create: jest.fn((x: any) => ({ ...x, id: 'session-unverified' })),
        } as any,
        mockTradeRepository,
        { count: jest.fn().mockResolvedValue(0), insert: jest.fn().mockResolvedValue({}), save: jest.fn().mockResolvedValue({}) } as any,
        { findOne: jest.fn().mockResolvedValue({ live_balance: 100, binance_api_key: 'k', binance_api_secret: 's' }), update: jest.fn().mockResolvedValue({}) } as any,
        { create: jest.fn((x: any) => x), save: jest.fn().mockResolvedValue({}) } as any,
        {
          sessionState: { balanceLive: 100, realTimeOrders: new Map() },
          startUds: jest.fn().mockResolvedValue(undefined),
          startBuffering: jest.fn(),
          initializeStopVerification: jest.fn(),
          fetchAllPositions: jest.fn().mockResolvedValue([]),
          replayBuffer: jest.fn(),
          setBinanceClient: jest.fn(),
          seedRealTimePosition: jest.fn(),
          start: jest.fn().mockResolvedValue({ status: 'started' }),
          setBalanceUpdateCallback: jest.fn(),
          setTradeUpdateCallback: jest.fn(),
          getStatus: jest.fn().mockReturnValue({ running: true, activeTrades: [] }),
        } as any,
        {
          tickerCache: { getPrice: jest.fn().mockReturnValue(0.21) },
          fetchPosition: jest.fn().mockResolvedValue({ symbol: 'DOGEUSDT', positionAmt: '0' }),
          fetchAllPositions: jest.fn().mockResolvedValue([]),
          fetchOpenOrders: jest.fn().mockResolvedValue([]),
          fetchAllOpenOrders: jest.fn().mockResolvedValue([]),
          recoverClosingContext: jest.fn().mockResolvedValue({ price: 0.21, verifiedExchangeFill: false }),
        } as any,
        { fetchExchangeInfo: jest.fn() } as any,
        { emit: jest.fn() } as any,
        {} as any,
        {} as any,
        { createClient: jest.fn().mockReturnValue({ restAPI: {} }) } as any,
        { log: jest.fn() } as any,
        { get: jest.fn().mockReturnValue('postgres://user:pass@localhost:5432/db') } as any,
      );

      await service.startSession(config, true, undefined, undefined, 'session-unverified');

      expect(mockTradeRepository.update).toHaveBeenCalledWith(
        'unverified-trade-1',
        expect.objectContaining({
          status: 'CLOSED_ORPHANED',
          is_reconciliation: true,
          pnl: 0,
        }),
      );
    });
  });
});
