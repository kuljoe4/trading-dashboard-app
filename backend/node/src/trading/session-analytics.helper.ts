import { Logger } from "@nestjs/common";
import { In, Repository } from "typeorm";
import { Session as SessionEntity } from "../models/entities/Session.entity";
import { TradeEntity } from "../models/entities/Trade.entity";
import { TERMINAL_STATUSES } from "../models/entities/constants";
import { Log as LogEntity } from "../models/entities/Log.entity";
import { Settings as SettingsEntity } from "../models/entities/Settings.entity";
import { BalanceHistory as BalanceHistoryEntity } from "../models/entities/BalanceHistory.entity";
import { TradingSessionService } from "../engine/trading_session.service";
import { AnalyticsService } from "../engine/analytics.service";
import { RrOptimizationService } from "../engine/rr-optimization.service";
import { AuditLogService } from "./audit-log.service";
import { roundEight } from "../lib/math";

export interface SessionAnalyticsContext {
  logger: Logger;
  sessionRunning: boolean;
  currentSessionId: string | null;
  analyticsCache: { data: any; ts: number } | null;
  lifetimeAnalyticsCache?: Map<string, { data: any; ts: number }>;
  lifetimeAnalyticsInFlight?: Map<string, Promise<any>>;
  CACHE_TTL_MS: number;
  logRateLimits: Map<string, { count: number; resetAt: number }>;
  sessionLogCounts: Map<string, number>;
  sessionRepository: Repository<SessionEntity>;
  tradeRepository: Repository<TradeEntity>;
  logRepository: Repository<LogEntity>;
  settingsRepository: Repository<SettingsEntity>;
  balanceHistoryRepository: Repository<BalanceHistoryEntity>;
  tradingSessionService: TradingSessionService;
  analyticsService: AnalyticsService;
  rrOptimizationService: RrOptimizationService;
  auditLog: AuditLogService;
}

export async function getStartingBalanceForSessionHelper(
  sessionRepository: Repository<SessionEntity>,
  sessionId: string,
): Promise<number | undefined> {
  const session = await sessionRepository.findOne({
    where: { id: sessionId },
    select: ["config", "tradingMode", "paperMode"] as any,
  });
  if (!session || !session.config) return undefined;
  const mode = session.tradingMode || (session.paperMode ? "paper" : "live");
  if (mode === "paper") return session.config.paper_starting_balance;
  if (mode === "testnet") {
    return (session.config as any).testnet_starting_balance;
  }
  return session.config.live_starting_balance;
}

export async function getHistoryHelper(
  ctx: SessionAnalyticsContext,
  sessionId?: string,
  limit?: number,
  includeSnapshot = false,
  cursor?: string,
  includeCounts = true,
) {
  const filterId =
    sessionId === "all" ? undefined : sessionId || ctx.currentSessionId;

  const MAX_PAGE_LIMIT = 1000;
  const takeLimit =
    typeof limit === "number" && limit > 0
      ? Math.min(limit, MAX_PAGE_LIMIT)
      : 500;
  const validClosedStatuses = TERMINAL_STATUSES.filter(
    (s) => s !== "ENTRY_FAILED",
  );
  const nowMs = Date.now();
  const cutoff7d = new Date(nowMs - 8 * 86400_000);
  const cutoff14d = new Date(nowMs - 15 * 86400_000);
  const cutoff30d = new Date(nowMs - 31 * 86400_000);
  const cutoff6m = new Date(nowMs - 186 * 86400_000);
  const cutoff1y = new Date(nowMs - 367 * 86400_000);

  let cursorTs: Date | null = null;
  let cursorId: string | null = null;
  if (cursor && typeof cursor === "string") {
    const sep = cursor.indexOf(":");
    if (sep > 0) {
      const tsNum = Number(cursor.slice(0, sep));
      const idPart = cursor.slice(sep + 1);
      if (Number.isFinite(tsNum) && tsNum > 0 && idPart.length > 0) {
        cursorTs = new Date(tsNum);
        cursorId = idPart;
      }
    }
  }

  const buildNextCursor = (lastTrade: any): string | null => {
    if (!lastTrade || !lastTrade.id) return null;
    const exitMs = lastTrade.exit_ts
      ? new Date(lastTrade.exit_ts).getTime()
      : 0;
    if (!Number.isFinite(exitMs) || exitMs <= 0) return null;
    return `${exitMs}:${lastTrade.id}`;
  };

  if (typeof (ctx.tradeRepository as any).createQueryBuilder === "function") {
    const selectCols = [
      "trade.id",
      "trade.symbol",
      "trade.direction",
      "trade.entry_price",
      "trade.qty",
      "trade.initial_sl",
      "trade.current_sl",
      "trade.max_rr_achieved",
      "trade.min_rr_achieved",
      "trade.time_to_mae_ms",
      "trade.time_to_mfe_ms",
      "trade.exit_rr",
      "trade.entry_ts",
      "trade.tp",
      "trade.pnl",
      "trade.realized_fee",
      "trade.funding_fee",
      "trade.status",
      "trade.exit_ts",
      "trade.exit_price",
      "trade.entry_signal_type",
      "trade.entry_signal_reason",
      "trade.entry_reason",
      ...(includeSnapshot ? ["trade.entry_signal_snapshot"] : []),
      "trade.initial_risk_usdt",
      "trade.exit_reason",
      "trade.exit_signal_type",
      "trade.exit_signal_reason",
      "trade.pnl_pct",
      "trade.entry_daily_change_pct",
      "trade.sessionId",
      "trade.strategy_label",
      "trade.is_reconciliation",
      "trade.is_knife",
      "trade.is_martingale",
      "trade.martingale_multiplier",
      "trade.martingale_step",
      "trade.martingale_threshold_reset",
      "session.id",
      "session.tradingMode",
      "session.paperMode",
    ];

    const qb = (ctx.tradeRepository as any)
      .createQueryBuilder("trade")
      .leftJoin("trade.session", "session")
      .select(selectCols)
      .where("trade.status IN (:...statuses)", {
        statuses: validClosedStatuses,
      });

    if (filterId) {
      qb.andWhere("trade.sessionId = :filterId", { filterId });
    }

    if (cursorTs && cursorId) {
      qb.andWhere(
        "(trade.exit_ts < :cursorTs OR (trade.exit_ts = :cursorTs AND trade.id < :cursorId))",
        { cursorTs, cursorId },
      );
    }

    const countQb = !cursorTs && includeCounts !== false
      ? (ctx.tradeRepository as any)
          .createQueryBuilder("trade")
          .select("COUNT(*)", "total")
          .addSelect("SUM(CASE WHEN trade.exit_ts >= :d7 THEN 1 ELSE 0 END)", "d7")
          .addSelect("SUM(CASE WHEN trade.exit_ts >= :d14 THEN 1 ELSE 0 END)", "d14")
          .addSelect("SUM(CASE WHEN trade.exit_ts >= :d30 THEN 1 ELSE 0 END)", "d30")
          .addSelect("SUM(CASE WHEN trade.exit_ts >= :m6 THEN 1 ELSE 0 END)", "m6")
          .addSelect("SUM(CASE WHEN trade.exit_ts >= :y1 THEN 1 ELSE 0 END)", "y1")
          .where("trade.status IN (:...statuses)", {
            statuses: validClosedStatuses,
          })
          .andWhere("COALESCE(trade.is_reconciliation, false) = false")
          .setParameters({
            d7: cutoff7d,
            d14: cutoff14d,
            d30: cutoff30d,
            m6: cutoff6m,
            y1: cutoff1y,
          })
      : null;

    if (countQb && filterId) {
      countQb.andWhere("trade.sessionId = :filterId", { filterId });
    }

    const orderedQb = qb.orderBy("trade.exit_ts", "DESC");
    if (typeof orderedQb.addOrderBy === "function") {
      orderedQb.addOrderBy("trade.id", "DESC");
    }

    const [rawRows, countRow] = await Promise.all([
      orderedQb.take(takeLimit + 1).getMany(),
      countQb && typeof countQb.getRawOne === "function"
        ? countQb.getRawOne().catch(() => null)
        : Promise.resolve(null),
    ]);

    const hasMore = rawRows.length > takeLimit;
    const rows = hasMore ? rawRows.slice(0, takeLimit) : rawRows;

    const trades = rows.map((t: any) => {
      const sess = t.session;
      const trading_mode =
        sess?.tradingMode || (sess?.paperMode === false ? "live" : "paper");
      const paper_mode = sess?.paperMode ?? trading_mode === "paper";
      const { session: _session, ...rest } = t;
      return {
        ...rest,
        trading_mode,
        paper_mode,
      };
    });

    const nextCursor = hasMore
      ? buildNextCursor(trades[trades.length - 1])
      : null;
    const d30Count = Number(countRow?.d30 ?? 0) || 0;
    const totalCount = countRow ? Number(countRow.total ?? 0) || 0 : trades.length;
    const closedCounts = countRow
      ? {
          total: totalCount,
          "7D": Number(countRow.d7 ?? 0) || 0,
          "14D": Number(countRow.d14 ?? 0) || 0,
          "4W": d30Count,
          "30D": d30Count,
          "6M": Number(countRow.m6 ?? 0) || 0,
          "1Y": Number(countRow.y1 ?? 0) || 0,
        }
      : undefined;

    return {
      trades,
      totalCount,
      nextCursor,
      hasMore,
      ...(closedCounts ? { closedCounts } : {}),
    };
  }

  const fallbackSelect: any[] = [
    "id",
    "symbol",
    "direction",
    "entry_price",
    "qty",
    "initial_sl",
    "current_sl",
    "max_rr_achieved",
    "min_rr_achieved",
    "time_to_mae_ms",
    "time_to_mfe_ms",
    "exit_rr",
    "entry_ts",
    "tp",
    "pnl",
    "realized_fee",
    "funding_fee",
    "status",
    "exit_ts",
    "exit_price",
    "entry_signal_type",
    "entry_signal_reason",
    "entry_reason",
    ...(includeSnapshot ? ["entry_signal_snapshot"] : []),
    "initial_risk_usdt",
    "exit_reason",
    "exit_signal_type",
    "exit_signal_reason",
    "pnl_pct",
    "entry_daily_change_pct",
    "sessionId",
    "strategy_label",
    "is_reconciliation",
    "is_knife",
    "is_martingale",
    "martingale_multiplier",
    "martingale_step",
    "martingale_threshold_reset",
  ];
  const closedTrades = await ctx.tradeRepository.find({
    select: fallbackSelect as any,
    where: {
      status: In(validClosedStatuses as any),
      ...(filterId ? { sessionId: filterId } : {}),
    },
    order: { exit_ts: "DESC", id: "DESC" } as any,
    take: takeLimit + 1,
  });

  const hasMore = closedTrades.length > takeLimit;
  const pageTrades = hasMore ? closedTrades.slice(0, takeLimit) : closedTrades;
  const nextCursor = hasMore
    ? buildNextCursor(pageTrades[pageTrades.length - 1])
    : null;
  return { trades: pageTrades, totalCount: pageTrades.length, nextCursor, hasMore };
}

export async function getAnalyticsHelper(ctx: SessionAnalyticsContext) {
  const now = Date.now();
  if (ctx.analyticsCache && now - ctx.analyticsCache.ts < ctx.CACHE_TTL_MS) {
    return ctx.analyticsCache.data;
  }

  let sessionId = ctx.currentSessionId;
  if (!sessionId) {
    const activeSession = await ctx.sessionRepository.findOne({
      where: { running: true },
      order: { startTime: "DESC" },
      select: ["id"] as any,
    });
    if (activeSession) {
      sessionId = activeSession.id;
      ctx.currentSessionId = sessionId;
      ctx.sessionRunning = true;
    }
  }

  let config: any = null;
  let balance = 10000;

  if (sessionId) {
    const session = await ctx.sessionRepository.findOne({
      where: { id: sessionId },
      select: ["id", "balance", "config", "tradingMode", "paperMode"] as any,
    });
    if (session) {
      config = session.config;
      const engineStatus = ctx.tradingSessionService.getStatus();
      balance = engineStatus.running
        ? session.paperMode
          ? engineStatus.balance_paper
          : engineStatus.balance_live
        : session.balance;
    }
  } else {
    const lastSession = await ctx.sessionRepository.findOne({
      where: {},
      order: { startTime: "DESC" },
      select: ["id", "config", "tradingMode", "paperMode"] as any,
    });
    const settings = await ctx.settingsRepository.findOne({
      where: { id: "default" },
      select: ["id", "paper_balance", "testnet_balance", "live_balance"] as any,
    });

    const mode =
      lastSession?.tradingMode ||
      (lastSession?.paperMode === false ? "live" : "paper");
    if (settings) {
      if (mode === "paper") balance = Number(settings.paper_balance);
      else if (mode === "testnet") balance = Number(settings.testnet_balance);
      else if (mode === "live") balance = Number(settings.live_balance);
    }
    config = lastSession?.config || null;
  }

  const trades = await ctx.tradeRepository.find({
    select: [
      "id",
      "pnl",
      "exit_ts",
      "status",
      "max_rr_achieved",
      "min_rr_achieved",
      "time_to_mae_ms",
      "time_to_mfe_ms",
      "exit_rr",
      "is_reconciliation",
      "initial_risk_usdt",
      "risk_usdt",
      "entry_price",
      "current_sl",
      "initial_sl",
      "qty",
    ] as any,
    where: {
      status: In(TERMINAL_STATUSES as any),
      ...(sessionId ? { sessionId } : {}),
    },
  });

  const startingBalance = sessionId
    ? (config?.paper_mode
        ? config?.paper_starting_balance
        : config?.live_starting_balance) ||
      (await getStartingBalanceForSessionHelper(ctx.sessionRepository, sessionId))
    : undefined;

  const result = ctx.analyticsService.calculateAnalytics(
    trades as any,
    startingBalance || 10000,
    balance,
  );

  try {
    const rrSample = trades.length > 2500 ? trades.slice(-2500) : trades;
    result.rrOptimization = ctx.rrOptimizationService.calculateRrOptimization(
      rrSample as any,
    );
  } catch (e) {
    ctx.logger.warn(
      `Failed to calculate RR optimization: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
  ctx.analyticsCache = { data: result, ts: now };
  return result;
}

export async function getLifetimeAnalyticsHelper(
  ctx: SessionAnalyticsContext,
  mode: "paper" | "testnet" | "live" = "paper",
) {
  const now = Date.now();
  const ttl = ctx.CACHE_TTL_MS || 60000;
  const cached = ctx.lifetimeAnalyticsCache?.get(mode);
  if (cached && now - cached.ts < ttl) {
    return cached.data;
  }

  const existingInFlight = ctx.lifetimeAnalyticsInFlight?.get(mode);
  if (existingInFlight) {
    return existingInFlight;
  }

  const computePromise = (async () => {
    const filteredTrades = await ctx.tradeRepository
      .createQueryBuilder("trade")
      .innerJoin("trade.session", "session")
      .select([
        "trade.id",
        "trade.pnl",
        "trade.exit_ts",
        "trade.status",
        "trade.max_rr_achieved",
        "trade.min_rr_achieved",
        "trade.time_to_mae_ms",
        "trade.time_to_mfe_ms",
        "trade.exit_rr",
        "trade.is_reconciliation",
        "trade.initial_risk_usdt",
        "trade.risk_usdt",
        "trade.entry_price",
        "trade.current_sl",
        "trade.initial_sl",
        "trade.qty",
        "trade.strategy_label",
        "trade.is_knife",
        "trade.is_martingale",
        "trade.martingale_multiplier",
        "trade.martingale_step",
        "trade.martingale_threshold_reset",
      ])
      .where("trade.status IN (:...statuses)", { statuses: TERMINAL_STATUSES })
      .andWhere("session.tradingMode = :mode", { mode })
      .orderBy("trade.exit_ts", "ASC")
      .getMany();

    const firstHistory = await ctx.balanceHistoryRepository.findOne({
      where: { tradingMode: mode as any },
      order: { timestamp: "ASC" },
    });

    const startingBalance =
      mode === "paper"
        ? 10000
        : firstHistory
          ? Number(firstHistory.balance) - Number(firstHistory.pnl)
          : 10000;
    const analytics = ctx.analyticsService.calculateAnalytics(
      filteredTrades as any,
      startingBalance,
    );

    try {
      const rrSample =
        filteredTrades.length > 2500 ? filteredTrades.slice(-2500) : filteredTrades;
      analytics.rrOptimization =
        ctx.rrOptimizationService.calculateRrOptimization(rrSample as any);
    } catch (e) {
      ctx.logger.warn(
        `Failed to calculate lifetime RR optimization: ${e instanceof Error ? e.message : String(e)}`,
      );
    }

    ctx.lifetimeAnalyticsCache?.set(mode, { data: analytics, ts: Date.now() });
    return analytics;
  })();

  ctx.lifetimeAnalyticsInFlight?.set(mode, computePromise);
  try {
    return await computePromise;
  } finally {
    if (ctx.lifetimeAnalyticsInFlight?.get(mode) === computePromise) {
      ctx.lifetimeAnalyticsInFlight.delete(mode);
    }
  }
}

export async function cleanupOldDataHelper(ctx: SessionAnalyticsContext) {
  try {
    const settings = await ctx.settingsRepository.findOne({
      where: { id: "default" },
    });
    const logRetentionDays = (settings as any)?.log_retention_days || 2;
    const tradeRetentionDays = (settings as any)?.trade_retention_days || 30;
    const klineRetentionDays = (settings as any)?.kline_retention_days || 1;

    const logCutoff = new Date(
      Date.now() - logRetentionDays * 24 * 60 * 60 * 1000,
    );
    const tradeCutoff = new Date(
      Date.now() - tradeRetentionDays * 24 * 60 * 60 * 1000,
    );

    const deletedLogs = await ctx.logRepository
      .createQueryBuilder()
      .delete()
      .where("ts < :cutoff", { cutoff: logCutoff.toISOString() })
      .execute();

    const deletedTrades = await ctx.tradeRepository
      .createQueryBuilder()
      .delete()
      .where("exit_ts < :cutoff", { cutoff: tradeCutoff })
      .andWhere("status IN (:...statuses)", { statuses: TERMINAL_STATUSES })
      .execute();

    if ((deletedTrades.affected || 0) > 0) {
      ctx.analyticsCache = null;
      ctx.lifetimeAnalyticsCache?.clear();
    }

    const balanceCutoff = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
    const deletedBalanceHistory = await ctx.balanceHistoryRepository
      .createQueryBuilder()
      .delete()
      .where("timestamp < :cutoff", { cutoff: balanceCutoff })
      .execute();

    const dayMs = 24 * 60 * 60 * 1000;
    const nowMs = Date.now();
    const cutoffShort =
      nowMs - Math.min(Math.max(klineRetentionDays, 1), 3) * dayMs;
    const cutoffMed = nowMs - 4 * dayMs;
    const cutoffHourly = nowMs - 10 * dayMs;
    const cutoff4h = nowMs - 35 * dayMs;
    const cutoffDaily = nowMs - 60 * dayMs;

    const deletedKlines = await ctx.sessionRepository.manager
      .createQueryBuilder()
      .delete()
      .from("klines")
      .where(
        "interval = '1m' OR " +
          "(interval IN ('3m', '5m') AND time < :cutoffShort) OR " +
          "(interval IN ('15m', '30m') AND time < :cutoffMed) OR " +
          "(interval IN ('1h', '2h') AND time < :cutoffHourly) OR " +
          "(interval IN ('4h', '6h', '8h', '12h') AND time < :cutoff4h) OR " +
          "(interval NOT IN ('1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '8h', '12h') AND time < :cutoffDaily)",
        {
          cutoffShort,
          cutoffMed,
          cutoffHourly,
          cutoff4h,
          cutoffDaily,
        },
      )
      .execute();

    const auditRetentionDays = (settings as any)?.audit_retention_days || 90;
    const deletedAudit = await ctx.auditLog.cleanup(auditRetentionDays);

    const runningSessions = await ctx.sessionRepository.find({
      where: { running: true },
      select: ["id"] as any,
    });
    const runningIds = new Set(runningSessions.map((s) => s.id));
    if (ctx.currentSessionId) runningIds.add(ctx.currentSessionId);

    let logRateLimitCleared = 0;
    for (const sid of ctx.logRateLimits.keys()) {
      if (!runningIds.has(sid)) {
        ctx.logRateLimits.delete(sid);
        logRateLimitCleared++;
      }
    }

    let sessionLogCountCleared = 0;
    for (const sid of ctx.sessionLogCounts.keys()) {
      if (!runningIds.has(sid)) {
        ctx.sessionLogCounts.delete(sid);
        sessionLogCountCleared++;
      }
    }

    const createQueryRunner = (ctx.sessionRepository as any)?.manager
      ?.connection?.createQueryRunner;
    if (typeof createQueryRunner === "function") {
      const queryRunner = (
        ctx.sessionRepository as any
      ).manager.connection.createQueryRunner();
      try {
        await queryRunner.connect();
        const sizeRows = await queryRunner.query(
          `SELECT pg_total_relation_size('klines') AS klines_bytes, pg_total_relation_size('log') AS log_bytes`,
        );
        const klinesBytes = Number(sizeRows?.[0]?.klines_bytes || 0);
        const logBytes = Number(sizeRows?.[0]?.log_bytes || 0);

        if (klinesBytes > 25 * 1024 * 1024) {
          await queryRunner.startTransaction();
          try {
            await queryRunner.query(`SET LOCAL work_mem = '4MB'`);
            await queryRunner.query(`SET LOCAL maintenance_work_mem = '16MB'`);
            await queryRunner.query(`DROP TABLE IF EXISTS "_klines_compact_keep"`);
            await queryRunner.query(`
              CREATE TEMP TABLE "_klines_compact_keep" ON COMMIT DROP AS
              SELECT "id", "symbol", "interval", "time", "open", "high", "low", "close", "volume"
              FROM (
                SELECT
                  "id", "symbol", "interval", "time", "open", "high", "low", "close", "volume",
                  ROW_NUMBER() OVER (PARTITION BY "symbol", "interval" ORDER BY "time" DESC) AS rn
                FROM "klines"
                WHERE "interval" <> '1m'
              ) ranked
              WHERE ranked.rn <= 150
            `);
            await queryRunner.query(`TRUNCATE TABLE "klines"`);
            await queryRunner.query(`
              INSERT INTO "klines" ("id", "symbol", "interval", "time", "open", "high", "low", "close", "volume")
              SELECT "id", "symbol", "interval", "time", "open", "high", "low", "close", "volume"
              FROM "_klines_compact_keep"
              ON CONFLICT ("id") DO NOTHING
            `);
            await queryRunner.commitTransaction();
          } catch (txErr) {
            if (queryRunner.isTransactionActive) {
              await queryRunner.rollbackTransaction().catch(() => {});
            }
            throw txErr;
          }
          try {
            await queryRunner.query(`ALTER TABLE "klines" SET UNLOGGED`);
          } catch {}
          try {
            await queryRunner.query(`CHECKPOINT`);
          } catch {}
          ctx.logger.log(
            `[DB Memory] Compacted bloated klines relation (${Math.round(klinesBytes / 1048576)}MB -> <3MB) atomically.`,
          );
        } else if (logBytes > 25 * 1024 * 1024) {
          await queryRunner.query(`VACUUM (ANALYZE) "log"`);
        }
      } catch (compactErr: any) {
        ctx.logger.debug(
          `Periodic DB size check/compaction skipped: ${compactErr?.message || compactErr}`,
        );
      } finally {
        await queryRunner.release().catch(() => {});
      }
    }

    ctx.logger.log(
      `Cleanup completed: ${deletedLogs.affected || 0} logs, ${deletedTrades.affected || 0} trades, ${deletedBalanceHistory.affected || 0} balance history, ${deletedKlines.affected || 0} klines, and ${deletedAudit || 0} audit entries removed. Tracker memory cleared for ${logRateLimitCleared + sessionLogCountCleared} stale sessions.`,
    );
  } catch (e: any) {
    ctx.logger.error(`Data cleanup failed: ${e.message}`);
  }
}
