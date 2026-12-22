import "reflect-metadata";
import {
  getHistoryHelper,
  getLifetimeAnalyticsHelper,
} from "../trading/session-analytics.helper";
import { EngineBroadcasterService } from "../engine/engine-broadcaster.service";

describe("Backend Resource Footprint & Caching Optimizations", () => {
  describe("getHistoryHelper includeCounts gating", () => {
    it("skips the 6-way count query when includeCounts=false and omits closedCounts", async () => {
      const sampleRow = {
        id: "t-1",
        symbol: "BTCUSDT",
        direction: "LONG",
        pnl: 12.5,
        status: "CLOSED",
        exit_ts: new Date("2026-12-20T00:00:00Z"),
        session: { id: "s-1", tradingMode: "paper", paperMode: true },
      };

      const rowsQb: any = {
        leftJoin: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        addSelect: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        setParameters: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        addOrderBy: jest.fn().mockReturnThis(),
        take: jest.fn().mockReturnThis(),
        getMany: jest.fn().mockResolvedValue([sampleRow]),
        getRawOne: jest.fn().mockResolvedValue({ total: "99", d7: "10" }),
      };

      const createQueryBuilder = jest.fn().mockReturnValue(rowsQb);
      const ctx: any = {
        currentSessionId: null,
        tradeRepository: { createQueryBuilder },
      };

      const leanRes = await getHistoryHelper(ctx, "all", 45, false, undefined, false);
      expect(createQueryBuilder).toHaveBeenCalledTimes(1);
      expect(rowsQb.getRawOne).not.toHaveBeenCalled();
      expect(leanRes.trades).toHaveLength(1);
      expect((leanRes as any).closedCounts).toBeUndefined();

      createQueryBuilder.mockClear();
      rowsQb.getRawOne.mockClear();

      const countedRes = await getHistoryHelper(ctx, "all", 45, false, undefined, true);
      expect(createQueryBuilder).toHaveBeenCalledTimes(2);
      expect(rowsQb.getRawOne).toHaveBeenCalledTimes(1);
      expect(countedRes.closedCounts?.total).toBe(99);
    });
  });

  describe("getLifetimeAnalyticsHelper TTL cache & in-flight deduplication", () => {
    it("caches results within TTL, deduplicates concurrent calls, and recomputes after invalidation", async () => {
      let resolveQuery!: (rows: any[]) => void;
      const getMany = jest.fn().mockImplementation(
        () =>
          new Promise((resolve) => {
            resolveQuery = resolve;
          }),
      );
      const qb: any = {
        innerJoin: jest.fn().mockReturnThis(),
        select: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        andWhere: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        getMany,
      };
      const calculateAnalytics = jest.fn().mockReturnValue({ totalTrades: 2, profitFactor: 1.8 });
      const calculateRrOptimization = jest.fn().mockReturnValue({ optimalRr: 2 });

      const ctx: any = {
        logger: { warn: jest.fn() },
        CACHE_TTL_MS: 60000,
        lifetimeAnalyticsCache: new Map(),
        lifetimeAnalyticsInFlight: new Map(),
        tradeRepository: { createQueryBuilder: jest.fn().mockReturnValue(qb) },
        balanceHistoryRepository: { findOne: jest.fn().mockResolvedValue(null) },
        analyticsService: { calculateAnalytics },
        rrOptimizationService: { calculateRrOptimization },
      };

      // Two concurrent calls share a single DB query
      const p1 = getLifetimeAnalyticsHelper(ctx, "paper");
      const p2 = getLifetimeAnalyticsHelper(ctx, "paper");
      resolveQuery([{ id: "t1", pnl: 10, exit_ts: new Date() }]);

      const [r1, r2] = await Promise.all([p1, p2]);
      expect(r1).toBe(r2);
      expect(getMany).toHaveBeenCalledTimes(1);
      expect(calculateAnalytics).toHaveBeenCalledTimes(1);

      // Subsequent call within TTL hits cache without querying Postgres
      const r3 = await getLifetimeAnalyticsHelper(ctx, "paper");
      expect(r3).toBe(r1);
      expect(getMany).toHaveBeenCalledTimes(1);

      // Clearing cache (e.g., on trade close) forces fresh DB query
      ctx.lifetimeAnalyticsCache.clear();
      getMany.mockResolvedValueOnce([{ id: "t1", pnl: 10, exit_ts: new Date() }, { id: "t2", pnl: 20, exit_ts: new Date() }]);
      await getLifetimeAnalyticsHelper(ctx, "paper");
      expect(getMany).toHaveBeenCalledTimes(2);
    });
  });

  describe("EngineBroadcasterService lazy analytics & monitoring gating", () => {
    const createBroadcaster = (monitoringCount: number) => {
      const sessionState: any = {
        listenerCount: 1,
        dashboardCount: 0,
        monitoringCount,
        closedTrades: [],
        getBalance: jest.fn().mockReturnValue(10000),
        stats: { totalPnl: 0, entryCount: 0, hitCount: 0 },
        apiStatus: {},
        statsVersion: 1,
        cachedClosedTradesStats: {},
        gateState: "OPEN",
        hibernating: false,
        paused: false,
        pausedStrategies: new Set(),
        strategyGateStates: new Map(),
      };
      const monitoringService: any = {
        getMetrics: jest.fn().mockReturnValue({ cpu: 12, rssMb: 120 }),
      };
      const analyticsService: any = {
        calculateAnalytics: jest.fn((trades: any[]) => ({
          totalTrades: trades.length,
        })),
      };
      const broadcastService: any = { broadcast: jest.fn() };
      const riskEngine: any = { canEnter: jest.fn().mockReturnValue({ allowed: true, reason: "OK" }) };
      const positionTracker: any = {
        activeList: jest.fn().mockReturnValue([]),
        totalRisk: jest.fn().mockReturnValue(0),
        peakRrSwitchHits: new Map(),
      };

      const broadcaster = new EngineBroadcasterService(
        { getPrice: jest.fn().mockReturnValue(null) } as any,
        sessionState,
        monitoringService,
        analyticsService,
        broadcastService,
        {} as any,
        riskEngine,
        positionTracker,
      );

      return { broadcaster, sessionState, monitoringService, analyticsService, broadcastService };
    };

    it("skips monitoringService.getMetrics() when monitoringCount is 0 and avoids eager analytics in broadcastTick", () => {
      const { broadcaster, monitoringService, analyticsService } = createBroadcaster(0);

      broadcaster.broadcastTick(
        [],
        { paper_mode: true, paper_starting_balance: 10000 } as any,
        [],
        false,
        () => [],
        () => ({ used_weight_1m: 0 }),
      );

      expect(monitoringService.getMetrics).not.toHaveBeenCalled();
      expect(analyticsService.calculateAnalytics).not.toHaveBeenCalled();
    });

    it("polls monitoringService.getMetrics() when monitoringCount > 0 and lazily updates analytics after closedTrades grows", () => {
      const { broadcaster, sessionState, monitoringService, analyticsService } = createBroadcaster(1);

      broadcaster.broadcastTick(
        [],
        { paper_mode: true, paper_starting_balance: 10000 } as any,
        [],
        false,
        () => [],
        () => ({ used_weight_1m: 0 }),
      );

      expect(monitoringService.getMetrics).toHaveBeenCalledTimes(1);
      expect(analyticsService.calculateAnalytics).not.toHaveBeenCalled();

      // First demand call computes analytics for 0 closed trades
      expect(broadcaster.getLastAnalyticsResult(10000)).toEqual({ totalTrades: 0 });
      expect(analyticsService.calculateAnalytics).toHaveBeenCalledTimes(1);

      // Repeat call with same closedTrades count hits cache
      expect(broadcaster.getLastAnalyticsResult(10000)).toEqual({ totalTrades: 0 });
      expect(analyticsService.calculateAnalytics).toHaveBeenCalledTimes(1);

      // Adding a closed trade immediately invalidates lazy cache (fixes stale trade_event analytics bug)
      sessionState.closedTrades.push({ id: "t-new", pnl: 50 });
      expect(broadcaster.getLastAnalyticsResult(10000)).toEqual({ totalTrades: 1 });
      expect(analyticsService.calculateAnalytics).toHaveBeenCalledTimes(2);
    });
  });

  describe("SessionService compact JSONB projection & on-demand config hydration", () => {
    it("keeps full config on top 3 sessions and projects trimmed JSONB fields on older rows when compact=true", async () => {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const { SessionService } = require("../trading/session.service");
      const headRows = [
        { id: "s-1", running: true, paperMode: true, tradingMode: "paper", balance: 1000, totalPnl: 10, strategyLabel: "A", startTime: new Date(), endTime: null, config: { strategy_label: "A", heavy_blob: [1, 2, 3] } },
      ];
      const tailRawRows = [
        {
          id: "s-4",
          running: false,
          paperMode: true,
          tradingMode: "paper",
          balance: 950,
          totalPnl: -50,
          strategyLabel: "OldStrat",
          startTime: new Date(),
          endTime: new Date(),
          cfg_scan_interval: "15m",
          cfg_trading_mode: "paper",
          cfg_strategy_label: "OldStrat",
          cfg_paper_mode: "true",
          cfg_variant_labels: [{ strategy_label: "Var1" }],
        },
      ];
      const tailQb: any = {
        select: jest.fn().mockReturnThis(),
        addSelect: jest.fn().mockReturnThis(),
        where: jest.fn().mockReturnThis(),
        orderBy: jest.fn().mockReturnThis(),
        offset: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        getRawMany: jest.fn().mockResolvedValue(tailRawRows),
      };
      const mockCtx: any = {
        engineMode: "paper",
        sessionRepository: {
          find: jest.fn().mockResolvedValue(headRows),
          createQueryBuilder: jest.fn().mockReturnValue(tailQb),
          findOne: jest.fn().mockResolvedValue({
            id: "s-4",
            paperMode: true,
            tradingMode: "paper",
            strategyLabel: "OldStrat",
            config: { strategy_label: "OldStrat", full_param: 42 },
          }),
        },
      };

      const rows: any[] = await SessionService.prototype.listSessions.call(mockCtx, 50, false, true);
      expect(rows).toHaveLength(2);
      expect(rows[0].config.heavy_blob).toEqual([1, 2, 3]);
      expect(rows[0]._configTrimmed).toBeUndefined();
      expect(rows[1]._configTrimmed).toBe(true);
      expect(rows[1].config).toEqual({
        scan_interval: "15m",
        trading_mode: "paper",
        strategy_label: "OldStrat",
        paper_mode: true,
        strategy_variants: [{ strategy_label: "Var1" }],
      });

      const hydrated = await SessionService.prototype.getSessionConfig.call(mockCtx, "s-4");
      expect(hydrated.id).toBe("s-4");
      expect(hydrated.config.full_param).toBe(42);
    });
  });
});
