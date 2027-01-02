import { ENGINE_MODE, EngineMode, getEngineMode } from "../lib/engine-mode";
import {
  Injectable,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
  BadRequestException,
  NotFoundException,
  ConflictException,
  Inject,
  Optional,
  forwardRef,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository, In, Like, IsNull } from "typeorm";
import { plainToInstance } from "class-transformer";
import { validate } from "class-validator";
import { Session as SessionEntity } from "../models/entities/Session.entity";
import { TradeEntity } from "../models/entities/Trade.entity";
import { TERMINAL_STATUSES } from "../models/entities/constants";
import { Log as LogEntity } from "../models/entities/Log.entity";
import { BalanceHistory as BalanceHistoryEntity } from "../models/entities/BalanceHistory.entity";
import { SessionConfig } from "../models/SessionConfig";
import { TradingSessionService } from "../engine/trading_session.service";
import { OrderManagerService } from "../engine/orderManager";
import { ENGINE_EVENTS } from "../engine/events";
import { EventEmitter2, OnEvent } from "@nestjs/event-emitter";
import { AuditLogService } from "./audit-log.service";
import { Trade } from "../models/Trade";
import { v4 as uuid } from "uuid";
import { Settings as SettingsEntity } from "../models/entities/Settings.entity";
import {
  checkTradFiAgreementWithBinance,
  pickTradFiProbeSymbolFromCatalog,
  signTradFiAgreementWithBinance,
} from "../engine/tradfi_agreement.helper";
import { decrypt } from "../lib/crypto";
import { ConfigValidationException } from "../lib/exceptions";
import { BinanceClientFactory, BinanceRequestQueue } from "../lib/binanceClientFactory";
import { DerivativesTradingUsdsFutures } from "@binance/derivatives-trading-usds-futures";
import { AnalyticsService } from "../engine/analytics.service";
import { RrOptimizationService } from "../engine/rr-optimization.service";
import { MarketFeedService } from "../engine/market_feed.service";
import {
  updateLogLevels,
  sanitize,
  formatValidationErrors,
} from "../lib/logger";
import { roundEight } from "../lib/math";
import { applyConfigPatch } from "../lib/configPatch";
import {
  CONFIG_LIMITS,
  EXIT_REASONS,
  ENGINE_CONSTANTS,
} from "../models/constants";
import {
  validateSessionConfig,
  sanitizeSavedConfigForResume as sanitizeSavedConfigForResumeHelper,
  deepMergeConfig,
} from "./session-config.helper";
import {
  finalizeOrphanedTradeHelper,
  discoverPositionStrategyHelper,
  hasMatchingOrProtectiveOrderHelper,
  getUntrackedPositionsHelper,
  adoptPositionManuallyHelper,
  handleAdoptPositionsHelper,
  adoptExchangePositionsHelper,
} from "./session-adoption.helper";
import {
  getAnalyticsHelper,
  getStartingBalanceForSessionHelper,
  getLifetimeAnalyticsHelper,
  cleanupOldDataHelper,
  getHistoryHelper,
} from "./session-analytics.helper";
import {
  resolveLiveBinanceCredentialsHelper,
  pickTradFiProbeSymbolHelper,
  checkTradFiAgreementStatusHelper,
  signTradFiAgreementHelper,
  recordPromotionEventHelper,
  getPromotionEventsHelper,
} from "./session-compliance.helper";

@Injectable()
export class SessionService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SessionService.name);

  private sessionRunning = false;
  private currentSessionId: string | null = null;
  private wsBroadcaster: (data: any) => void = () => {};

  // BOLT OPTIMIZATION: Non-blocking asynchronous log write queue & debounced flush
  private logWriteQueue: Array<{
    id?: string;
    sessionId: string;
    ts: string;
    level: string;
    msg: string;
  }> = [];
  private logFlushTimer: NodeJS.Timeout | null = null;
  private isFlushingLogs = false;
  private readonly LOG_FLUSH_INTERVAL_MS = 500;
  private readonly LOG_FLUSH_BATCH_SIZE = 50;

  private analyticsCache: { data: any; ts: number } | null = null;
  private lifetimeAnalyticsCache = new Map<string, { data: any; ts: number }>();
  private lifetimeAnalyticsInFlight = new Map<string, Promise<any>>();
  private readonly CACHE_TTL_MS = 60000; // 1 minute

  private invalidateAnalyticsCaches() {
    this.analyticsCache = null;
    this.lifetimeAnalyticsCache.clear();
  }

  // DATA-CONSISTENCY: Fields that cannot be modified while a session is active
  private static readonly IMMUTABLE_SESSION_FIELDS = [
    "trading_mode",
    "paper_mode",
    "paper_starting_balance",
    "testnet_starting_balance",
    "live_starting_balance",
  ];

  // SENTINEL: In-memory tracking to prevent database-heavy count() and log spamming
  private logRateLimits = new Map<string, { count: number; resetAt: number }>();
  private recentLogs = new Map<string, { hash: string, timestamp: number }>();
  private sessionLogCounts = new Map<string, number>();
  private adoptingSymbols: Set<string> = new Set();

  // BOLT: In-memory state tracking to debounce high-frequency open trade tick updates
  private openTradeLastSavedState = new Map<
    string,
    {
      current_sl: number;
      tp: number | null;
      rr_sequence_index: number;
      qty: number;
      status: string;
      pnl: number;
      max_rr_achieved: number;
      lastSavedTs: number;
    }
  >();

  constructor(
    @InjectRepository(SessionEntity)
    private sessionRepository: Repository<SessionEntity>,
    @InjectRepository(TradeEntity)
    private tradeRepository: Repository<TradeEntity>,
    @InjectRepository(LogEntity)
    private logRepository: Repository<LogEntity>,
    @InjectRepository(SettingsEntity)
    private settingsRepository: Repository<SettingsEntity>,
    @InjectRepository(BalanceHistoryEntity)
    private balanceHistoryRepository: Repository<BalanceHistoryEntity>,
    private tradingSessionService: TradingSessionService,
    @Inject(forwardRef(() => OrderManagerService))
    private orderManager: OrderManagerService,
    private marketFeed: MarketFeedService,
    private eventEmitter: EventEmitter2,
    private analyticsService: AnalyticsService,
    private rrOptimizationService: RrOptimizationService,
    private binanceClientFactory: BinanceClientFactory,
    private readonly auditLog: AuditLogService,
    private configService: ConfigService,
  ) {}

  public clearBan() {
    this.logger.log(`Manual request to clear Binance API ban.`);
    BinanceRequestQueue.setCooldownUntil(0);
    this.eventEmitter.emit('binance.api_limit_cleared');
  }

  async onModuleInit() {
    this.logger.log("SessionService initializing...");

    // DEPLOY-03: Log truncated DB host to help verify environment isolation
    try {
      const dbUrl = this.configService.get<string>("DATABASE_URL");
      if (dbUrl) {
        // Robust parsing using URL constructor to handle special characters in passwords
        const url = new URL(dbUrl);
        const dbHost = url.hostname || "unknown";
        const truncatedHost =
          dbHost.length > 8
            ? `***${dbHost.substring(dbHost.length - 8)}`
            : dbHost;
        this.logger.log(
          `[Diagnostic] Connected to Database Host: ${truncatedHost}`,
        );
      }
    } catch (e) {
      this.logger.warn(
        `[Diagnostic] Could not identify DB host: ${e instanceof Error ? e.message : String(e)}`,
      );
    }

    // RESEARCH: Load persistent API ban status on startup to prevent immediate retry cycles
    try {
    } catch (e) {
      this.logger.error(
        `Failed to execute onModuleInit setup: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
    // SEC-02: Defer initial cleanup by 30s so startup boot + warmup does not spike DB memory/IO, then run every 1 hour
    const initialCleanupTimer = setTimeout(
      () =>
        this.cleanupOldData().catch((e) =>
          this.logger.error(`Initial cleanup failed: ${e.message}`),
        ),
      30 * 1000,
    );
    if (initialCleanupTimer?.unref) initialCleanupTimer.unref();

    const cleanupInterval = setInterval(
      () =>
        this.cleanupOldData().catch((e) =>
          this.logger.error(`Periodic cleanup failed: ${e.message}`),
        ),
      1 * 60 * 60 * 1000,
    );

    if (cleanupInterval?.unref) cleanupInterval.unref();
    this.logger.log("Checking security configurations...");
    // DEPLOY-02: Check ENCRYPTION_KEY and ADMIN_API_KEY in production
    // Note: We only log errors here to avoid boot loops. Enforcement happens at the operation level.
    if (process.env.NODE_ENV === "production") {
      if (!process.env.ENCRYPTION_KEY) {
        this.logger.error(
          "CRITICAL: ENCRYPTION_KEY is not set in production! App will fail on sensitive operations.",
        );
      }
      if (!process.env.ADMIN_API_KEY) {
        this.logger.error(
          "CRITICAL: ADMIN_API_KEY is not set in production! App is UNPROTECTED.",
        );
      }
    }

    // Ensure default settings exist
    this.logger.log("Ensuring default settings exist...");
    const settings = await this.settingsRepository.findOne({
      where: { id: "default" },
    });
    if (!settings) {
      this.logger.log("Initializing default settings...");
      await this.settingsRepository.save(
        this.settingsRepository.create({
          id: "default",
          paper_balance: 10000.0,
          testnet_balance: 0,
          live_balance: 0,
        }),
      );
    }

    // Cleanup any sessions marked as running in the database on startup
    // BOLT: Optimize startup cleanup with a single bulk update instead of a loop.
    // Note: Associated open trades are flagged with is_reconciliation: true during startSession().
    this.logger.log("Cleaning up stale running sessions...");
    const updateResult = await this.sessionRepository.update(
      { running: true },
      {
        running: false,
        endTime: new Date(),
      },
    );
    if (updateResult.affected && updateResult.affected > 0) {
      this.logger.verbose(
        `Cleaned up ${updateResult.affected} stale running sessions`,
      );
    }

    // DATA-03: One-time population of strategy_label for legacy trades to fix 'Uncategorized' issue
    this.logger.log("Populating strategy_label for legacy trades...");
    try {
      const tradeUpdateResult = await this.tradeRepository
        .createQueryBuilder()
        .update(TradeEntity)
        .set({ strategy_label: "Momentum Strategy" })
        .where("strategy_label IS NULL")
        .execute();
      if (tradeUpdateResult.affected && tradeUpdateResult.affected > 0) {
        this.logger.log(
          `Initialized strategy_label for ${tradeUpdateResult.affected} legacy trades`,
        );
      }
    } catch (e: any) {
      this.logger.error(
        `Failed to initialize legacy trade labels: ${e.message}`,
      );
    }

    this.logger.log("Wiring balance and trade updates...");
    // Wire balance updates to persistence (legacy/standalone updates)
    this.tradingSessionService.setBalanceUpdateCallback(
      async (balance, pnl) => {
        const sessionId = this.currentSessionId;
        if (sessionId && pnl === 0) {
          const queryRunner =
            this.sessionRepository.manager.connection.createQueryRunner();
          await queryRunner.connect();
          await queryRunner.startTransaction();
          try {
            // Lock Session row to ensure consistency and fetch mode
            const session = await queryRunner.manager.findOne(SessionEntity, {
              where: { id: sessionId },
              lock: { mode: "pessimistic_write" },
              select: ["id", "tradingMode", "paperMode", "config"] as any,
            });

            if (session) {
              const mode =
                session.tradingMode || (session.paperMode ? "paper" : "live");

              // DATA-CONSISTENCY: Use trade summation for PnL in ALL modes (including Paper)
              // to ensure consistency and prevent corruption from external balance adjustments.
              const aggregation = await queryRunner.manager
                .createQueryBuilder(TradeEntity, "trade")
                .select("SUM(trade.pnl)", "sum")
                .where("trade.sessionId = :sessionId", { sessionId })
                .andWhere("trade.status IN (:...statuses)", {
                  statuses: [...TERMINAL_STATUSES, "OPEN"],
                })
                .getRawOne();

              const realizedPnl = roundEight(Number(aggregation?.sum || 0));

              await queryRunner.manager.update(SessionEntity, sessionId, {
                balance,
                totalPnl: realizedPnl,
              });

              const updateData: any = {};
              if (mode === "paper") updateData.paper_balance = balance;
              else if (mode === "testnet") updateData.testnet_balance = balance;
              else if (mode === "live") updateData.live_balance = balance;
              await queryRunner.manager.update(
                SettingsEntity,
                "default",
                updateData,
              );
            }
            await queryRunner.commitTransaction();
          } catch (error) {
            await queryRunner.rollbackTransaction();
            this.logger.error(
              `Failed to sync standalone balance for session ${sessionId}: ${error instanceof Error ? error.message : String(error)}`,
            );
          } finally {
            await queryRunner.release();
          }
        }
      },
    );

    // Wire trade updates to persistence
    this.tradingSessionService.setTradeUpdateCallback(
      async (trade, balance) => {
        await this.saveTradeAtomic(trade, balance);
      },
    );

    this.logger.log("SessionService initialization complete.");
  }

  private isShuttingDown = false;

  async onModuleDestroy() {
    this.logger.log("SessionService destroying, flushing pending trade & log queues...");
    if (typeof (this.tradingSessionService as any)?.gracefulShutdown === "function") {
      await (this.tradingSessionService as any).gracefulShutdown("SIGTERM").catch(() => {});
    }
    await this.saveTradePromiseChain.catch(() => {});
    await this.flushLogQueue();
    this.isShuttingDown = true;
  }

  @OnEvent(ENGINE_EVENTS.LOG_MESSAGE)
  async handleEngineLog(payload: {
    msg: string;
    level?: "info" | "warn" | "error";
    channel?: string;
    symbol?: string;
    tradeId?: string;
  }) {
    await this.logMessage(payload.msg, payload.level || "info", {
      channel: payload.channel,
      symbol: payload.symbol,
      tradeId: payload.tradeId,
    });
  }

  private validateTrade(trade: any): boolean {
    return (
      trade.symbol != null &&
      trade.entry_price != null &&
      !isNaN(Number(trade.entry_price)) &&
      trade.qty != null &&
      !isNaN(Number(trade.qty)) &&
      trade.status != null
    );
  }

  private saveTradePromiseChain: Promise<any> = Promise.resolve();

  async saveTradeAtomic(trade: any, balance: number) {
    // Audit Item 13: Mutex/Promise chain to prevent race conditions during atomic saves.
    // Keep the internal chain self-healing so one transient DB failure never poisons subsequent saves.
    const nextSave = this.saveTradePromiseChain.then(() =>
      this.executeSaveTradeAtomic(trade, balance),
    );
    this.saveTradePromiseChain = nextSave.catch(() => {});
    try {
      return await nextSave;
    } catch (e: any) {
      this.logger.error(`Atomic save failed in chain: ${e?.message || e}`);
      throw e;
    }
  }

  private async executeSaveTradeAtomic(trade: any, balance: number) {
    if (!this.validateTrade(trade)) {
      this.logger.warn(
        `Attempted to save invalid trade ${trade.symbol}, skipping.`,
      );
      return;
    }

    const sessionId = this.currentSessionId || trade.sessionId;
    if (!sessionId) {
      this.logger.warn(
        `Cannot save trade ${trade.symbol}: No sessionId found.`,
      );
      return;
    }

    const dataSource = this.tradeRepository?.manager?.connection as any;
    const isDriverDisconnected =
      dataSource &&
      typeof dataSource.isInitialized === "boolean" &&
      !dataSource.isInitialized;
    if (this.isShuttingDown || isDriverDisconnected) {
      this.logger.warn(
        `Skipping trade save for ${trade.symbol} during shutdown (DB driver disconnected).`,
      );
      return;
    }

    const isTradeOpen = trade.status === "OPEN";

    // 0. OPEN TRADE DEBOUNCE / SKIP UNNECESSARY DB WRITES
    // If trade is OPEN, check if critical persistence fields (current_sl, tp, rr_sequence_index, qty, status, pnl) changed.
    // Routine mark_price / max_rr_achieved updates on open trades are throttled to at most once per 60s
    // and use a lightweight column-targeted UPDATE (avoiding 8KB+ JSONB TOAST dead-tuple bloat in Postgres shared_buffers).
    let isRoutineTickOnly = false;
    if (isTradeOpen && trade.id) {
      const lastState = this.openTradeLastSavedState.get(trade.id);
      if (lastState) {
        const criticalChanged =
          Number(trade.current_sl || 0) !== lastState.current_sl ||
          Number(trade.tp || 0) !== (lastState.tp || 0) ||
          Number(trade.rr_sequence_index ?? -1) !== lastState.rr_sequence_index ||
          Number(trade.qty || 0) !== lastState.qty ||
          trade.status !== lastState.status ||
          Number(trade.pnl || 0) !== lastState.pnl;

        const currentMaxRr = Number(trade.max_rr_achieved || 0);
        const prevSavedMaxRr = Number(lastState.max_rr_achieved || 0);
        const peakRrIncreased = currentMaxRr > prevSavedMaxRr;

        const timeElapsed = Date.now() - lastState.lastSavedTs;
        if (!criticalChanged) {
          if (!peakRrIncreased && timeElapsed < 60000) {
            // Skip database write for routine tick update
            return;
          }
          isRoutineTickOnly = true;
        }
      }
    } else if (!isTradeOpen && trade.id) {
      this.openTradeLastSavedState.delete(trade.id);
    }

    // 1. STREAMLINED PERSISTENCE FOR OPEN TRADES
    // Bypasses FOR UPDATE pessimistic session locks and redundant SUM(trade.pnl), Session, Settings, & BalanceHistory updates
    if (isTradeOpen) {
      try {
        if (isRoutineTickOnly && trade.id && typeof this.tradeRepository.update === 'function') {
          await this.tradeRepository.update(trade.id, {
            mark_price: trade.mark_price,
            last_price: trade.last_price,
            max_rr_achieved: roundEight(Number(trade.max_rr_achieved || 0)),
            min_rr_achieved: roundEight(Number(trade.min_rr_achieved || 0)),
            ...(trade.time_to_mae_ms !== undefined ? { time_to_mae_ms: trade.time_to_mae_ms } : {}),
            ...(trade.time_to_mfe_ms !== undefined ? { time_to_mfe_ms: trade.time_to_mfe_ms } : {}),
            updated_at: new Date(),
          });
        } else {
          const persistenceTrade = { ...trade };
          delete (persistenceTrade as any)._sig_json;
          persistenceTrade.pnl = Number(trade.pnl || 0);
          persistenceTrade.pnl_pct = 0;

          const tradeEntity = this.tradeRepository.create({
            ...persistenceTrade,
            exit_signal_type: trade.exit_signal_type,
            exit_signal_reason: trade.exit_signal_reason,
            exit_signals_status: trade.exit_signals_status,
            entry_signal_type: trade.entry_signal_type,
            entry_signal_confidence: trade.entry_signal_confidence,
            entry_signal_snapshot: trade.entry_signal_snapshot,
            mark_price: trade.mark_price,
            last_price: trade.last_price,
            close_attempts: trade.close_attempts || 0,
            last_close_attempt_ts: trade.last_close_attempt_ts,
            close_blocked: !!trade.close_blocked,
            illiquid_blocked: !!trade.illiquid_blocked,
            sessionId,
          });

          await this.tradeRepository.save(tradeEntity);
        }

        if (trade.id) {
          this.openTradeLastSavedState.set(trade.id, {
            current_sl: Number(trade.current_sl || 0),
            tp: trade.tp ? Number(trade.tp) : null,
            rr_sequence_index: Number(trade.rr_sequence_index ?? -1),
            qty: Number(trade.qty || 0),
            status: trade.status,
            pnl: Number(trade.pnl || 0),
            max_rr_achieved: Number(trade.max_rr_achieved || 0),
            lastSavedTs: Date.now(),
          });
        }
        return;
      } catch (error) {
        const errorMsg = error instanceof Error ? error.message : String(error);
        this.logger.error(
          `[CRITICAL] Streamlined open trade save failed for ${trade.symbol}: ${errorMsg}`,
        );
        throw error;
      }
    }

    // 2. FULL ATOMIC TRANSACTION FOR TERMINAL TRADE CLOSURES & BALANCE UPDATES
    const queryRunner =
      this.sessionRepository.manager.connection.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      // Lock Session row to serialize all updates for this session and fetch metadata
      const session = await queryRunner.manager.findOne(SessionEntity, {
        where: { id: sessionId },
        lock: { mode: "pessimistic_write" },
        select: ["id", "tradingMode", "paperMode", "config"] as any,
      });

      if (!session) {
        throw new Error(`Session ${sessionId} not found during atomic save.`);
      }

      const persistenceTrade = { ...trade };
      delete (persistenceTrade as any)._sig_json;

      const tradeEntity = this.tradeRepository.create({
        ...persistenceTrade,
        exit_signal_type: trade.exit_signal_type,
        exit_signal_reason: trade.exit_signal_reason,
        exit_signals_status: trade.exit_signals_status,
        entry_signal_type: trade.entry_signal_type,
        entry_signal_confidence: trade.entry_signal_confidence,
        entry_signal_snapshot: trade.entry_signal_snapshot,
        mark_price: trade.mark_price,
        last_price: trade.last_price,
        close_attempts: trade.close_attempts || 0,
        last_close_attempt_ts: trade.last_close_attempt_ts,
        close_blocked: !!trade.close_blocked,
        illiquid_blocked: !!trade.illiquid_blocked,
        sessionId,
      });
      await queryRunner.manager.save(TradeEntity, tradeEntity);

      // Update Session PnL and Balance
      // DATA-CONSISTENCY: Use trade summation for PnL in ALL modes (including Paper)
      // to ensure consistency and prevent corruption from manual balance adjustments.
      const aggregation = await queryRunner.manager
        .createQueryBuilder(TradeEntity, "trade")
        .select("SUM(trade.pnl)", "sum")
        .where("trade.sessionId = :sessionId", { sessionId })
        .andWhere("trade.status IN (:...statuses)", {
          statuses: [...TERMINAL_STATUSES, "OPEN"],
        })
        .getRawOne();

      const realizedPnl = roundEight(Number(aggregation?.sum || 0));

      await queryRunner.manager.update(SessionEntity, sessionId, {
        balance,
        totalPnl: realizedPnl,
      });

      // Update Global Settings and record History for all modes
      if (session) {
        const mode =
          session.tradingMode || (session.paperMode ? "paper" : "live");
        const updateData: any = {};
        if (mode === "paper") updateData.paper_balance = balance;
        else if (mode === "testnet") updateData.testnet_balance = balance;
        else if (mode === "live") updateData.live_balance = balance;

        await queryRunner.manager.update(SettingsEntity, "default", updateData);

        // Record Balance Snapshot strictly on trade completion
        if (trade.status !== "OPEN") {
          const snapshot = this.balanceHistoryRepository.create({
            timestamp: new Date(),
            balance: balance,
            pnl: roundEight(trade.pnl || 0),
            type: "TRADE_CLOSE",
            sessionId: sessionId,
            tradeId: trade.id,
            tradingMode: mode as any,
          });
          await queryRunner.manager.save(BalanceHistoryEntity, snapshot);
        }
      }

      await queryRunner.commitTransaction();
      if (trade.status !== "OPEN") {
        this.invalidateAnalyticsCaches();
      }
      this.logger.verbose(
        `Transaction committed: Saved trade ${trade.symbol} (${trade.status}) and updated session ${sessionId}`,
      );
    } catch (error) {
      await queryRunner.rollbackTransaction();
      const errorMsg = error instanceof Error ? error.message : String(error);
      this.logger.error(
        `[CRITICAL] Transaction rolled back for ${trade.symbol}: ${errorMsg}`,
      );

      // SRE: Enhance visibility into persistence failures for debugging
      if (errorMsg.includes("column") || errorMsg.includes("relation")) {
        this.logger.error(
          `[DB_SCHEMA_MISMATCH] Potential schema drift detected during trade save: ${errorMsg}`,
        );
      }

      throw error;
    } finally {
      await queryRunner.release();
    }
  }

  async saveTrade(trade: any) {
    // Legacy method, keeping for compatibility if needed, but routing to atomic
    const status = await this.getStatus();
    await this.saveTradeAtomic(trade, status.balance);
  }

  private validateConfig(config: Partial<SessionConfig>) {
    return validateSessionConfig(config);
  }

  private sanitizeSavedConfigForResume(rawConfig: any, mode: string, paperMode: boolean) {
    return sanitizeSavedConfigForResumeHelper(rawConfig, mode, paperMode);
  }

  @Optional() @Inject(ENGINE_MODE)
  private readonly engineMode: EngineMode | null | undefined = getEngineMode();

  getEngineMode() {
    return this.engineMode ?? undefined;
  }

  stopVerification(refresh: boolean) {
    const verifier = this.tradingSessionService.sessionState.stopVerification;
    if (!this.isSessionRunning() || !verifier || this.engineMode === 'paper') {
      throw new ConflictException('Stop verification requires a running Live session.');
    }
    return refresh ? verifier.verify() : verifier.report ?? null;
  }

  isSessionRunning() {
    return this.sessionRunning && !this.startingSession;
  }

  private startingSession = false;

  async startSession(
    config: SessionConfig,
    paperMode: boolean,
    sessionId?: string,
    ip?: string,
    userAgent?: string,
  ) {
    if (this.sessionRunning || this.startingSession) {
      throw new ConflictException("Session already running or starting");
    }
    this.startingSession = true;
    try {
      return await this.startSessionInternal(config, paperMode, sessionId, ip, userAgent);
    } finally {
      this.startingSession = false;
    }
  }

  private assertEngineMode(mode: string) {
    if (this.engineMode && mode !== this.engineMode) {
      throw new ConflictException(`This engine only runs ${this.engineMode} sessions.`);
    }
  }

  private async startSessionInternal(
    config: SessionConfig,
    paperMode: boolean,
    sessionId?: string,
    ip?: string,
    userAgent?: string,
  ) {
    let mode = config.trading_mode || (paperMode ? "paper" : "live");
    let session: any;

    if (sessionId) {
      session = await this.sessionRepository.findOne({
        where: { id: sessionId },
      });
      if (!session) throw new NotFoundException("Session not found");

      mode = session.tradingMode || session.config?.trading_mode || (session.paperMode ? "paper" : "live");
      this.assertEngineMode(mode);
      paperMode = mode === "paper";

      if (mode !== "paper" && !process.env.ENCRYPTION_KEY) {
        throw new ConfigValidationException(
          "ENCRYPTION_KEY must be set to start a session in live or testnet mode.",
        );
      }

      const normalizedSavedConfig = this.sanitizeSavedConfigForResume(session.config, mode, paperMode);
      // CODE-03: Validate config on restart
      this.validateConfig(normalizedSavedConfig);

      // Update session to running
      session.running = true;
      session.config = normalizedSavedConfig;
      await this.sessionRepository.save(session);

      // Use existing config and balance
      config = normalizedSavedConfig as SessionConfig;

      // Preserving starting balance if it exists in the config to maintain correct PnL calculation across restarts
      if (mode === "paper") {
        config.paper_starting_balance =
          config.paper_starting_balance ||
          roundEight(Number(session.balance) - Number(session.totalPnl));
      } else if (mode === "testnet") {
        (config as any).testnet_starting_balance =
          (config as any).testnet_starting_balance ||
          roundEight(Number(session.balance) - Number(session.totalPnl));
      } else {
        config.live_starting_balance =
          config.live_starting_balance ||
          roundEight(Number(session.balance) - Number(session.totalPnl));
      }
    } else {
      this.assertEngineMode(mode);
      if (mode !== "paper" && !process.env.ENCRYPTION_KEY) {
        throw new ConfigValidationException(
          "ENCRYPTION_KEY must be set to start a session in live or testnet mode.",
        );
      }

      // Force mode consistency: testnet/live must have paper_mode disabled
      if (mode === "testnet" || mode === "live") {
        config.paper_mode = false;
        paperMode = false;
      } else {
        config.paper_mode = true;
        paperMode = true;
      }

      // Deep validation of dependent fields
      this.validateConfig(config);

      // Ensure starting balance is explicitly in the config for new sessions
      if (mode === "paper") {
        // Inherit from settings if not explicitly provided
        if (
          config.paper_starting_balance === undefined ||
          config.paper_starting_balance === null
        ) {
          const settings = await this.settingsRepository.findOne({
            where: { id: "default" },
          });
          config.paper_starting_balance = settings
            ? Number(settings.paper_balance)
            : 10000.0;
        }
      } else if (mode === "testnet") {
        if (
          config.testnet_starting_balance === undefined ||
          config.testnet_starting_balance === null
        ) {
          const settings = await this.settingsRepository.findOne({
            where: { id: "default" },
          });
          // Note: If Binance fetch is used later, this acts as a fallback for the risk engine
          config.testnet_starting_balance = settings
            ? Number(settings.testnet_balance)
            : 0;
        }
      } else {
        if (
          config.live_starting_balance === undefined ||
          config.live_starting_balance === null
        ) {
          const settings = await this.settingsRepository.findOne({
            where: { id: "default" },
          });
          config.live_starting_balance = settings
            ? Number(settings.live_balance)
            : 0;
        }
      }

      session = this.sessionRepository.create({
        running: true,
        paperMode,
        tradingMode: config.trading_mode || (paperMode ? "paper" : "live"),
        balance:
          mode === "paper"
            ? config.paper_starting_balance
            : mode === "testnet"
              ? (config as any).testnet_starting_balance
              : config.live_starting_balance,
        strategyLabel: config.strategy_label || "Momentum Strategy",
        config,
      });
      session = await this.sessionRepository.save(session);
    }

    this.currentSessionId = session.id;
    this.sessionRunning = true;

    try {

    // Load potentially orphaned open trades for reconciliation
    // For the active session, we'll resume these trades in the engine
    let openTrades: TradeEntity[] = [];
    try {
      openTrades = await this.tradeRepository.find({
        where: { status: "OPEN" as any },
      });
    } catch (e: any) {
      this.logger.error(
        `Failed to fetch open trades for reconciliation: ${e.message}`,
      );
      // Check if it's a schema issue and provide more context
      if (e.message.includes("column") || e.message.includes("relation")) {
        this.logger.error(
          "CRITICAL: Database schema mismatch detected. Ensure all migrations have run successfully.",
        );
      }
      throw e; // Still throw because we can't safely proceed without knowing open trades
    }

    // Instantiate Binance client if not in paper mode
    let binanceClient: DerivativesTradingUsdsFutures | null = null;
    if (mode !== "paper") {
      const settings = await this.settingsRepository.findOne({
        where: { id: "default" },
        select: [
          "id",
          "binance_api_key",
          "binance_api_secret",
          "binance_testnet_api_key",
          "binance_testnet_api_secret",
          "proxy_url"
        ] as any,
      });
      if (!settings)
        throw new NotFoundException(
          "Settings not found. Please configure API keys first.",
        );

      const isTestnet = mode === "testnet";
      const key = isTestnet
        ? settings.binance_testnet_api_key
        : settings.binance_api_key;
      const secret = isTestnet
        ? settings.binance_testnet_api_secret
        : settings.binance_api_secret;

      if (!key || !secret) {
        throw new BadRequestException(
          `Binance ${isTestnet ? "Testnet" : "Live"} API keys are not configured.`,
        );
      }

      const decryptedKey = decrypt(key);
      const decryptedSecret = decrypt(secret);

      if (!decryptedKey || !decryptedSecret) {
        throw new BadRequestException(
          `Binance ${isTestnet ? "Testnet" : "Live"} API keys cannot be successfully decrypted. Please check or re-configure them in Settings.`,
        );
      }

      binanceClient = this.binanceClientFactory.createClient(
        decryptedKey,
        decryptedSecret,
        isTestnet,
        settings.proxy_url || undefined
      );
    }

    // CHRONOS: Start User Data Stream buffering BEFORE any REST snapshot reconciliation
    // to eliminate the blind spot where exchange activity during startup is missed.
    if (binanceClient && mode !== "paper") {
      await this.tradingSessionService.startUds(binanceClient);
      this.tradingSessionService.startBuffering();
    }

    // DATA-07: Ensure exchange filters are loaded BEFORE reconciliation to avoid "Symbol not found" errors
    try {
      const isTestnet = mode === "testnet";
      const restBase = isTestnet
        ? ENGINE_CONSTANTS.BINANCE_TESTNET_REST_URL
        : ENGINE_CONSTANTS.BINANCE_REST_BASE;
      await this.marketFeed.fetchExchangeInfo(restBase);
    } catch (e) {
      this.logger.error(
        `Failed to pre-load exchange info: ${e instanceof Error ? e.message : String(e)}`,
      );
    }

    // 1. Reconciliation Prep: Identification of potential orphans.
    // SRE: Deferring final closure of orphans until exchange state is verified.
    let potentialOrphans: TradeEntity[] = [];
    let recalculationNeeded = false;

    for (const trade of openTrades) {
      let isOrphaned = false;
      let orphanReason = "";

      if (trade.sessionId) {
        const tSession = await this.sessionRepository.findOne({
          where: { id: trade.sessionId },
        });
        if (this.engineMode && (!tSession || (tSession.tradingMode || tSession.config?.trading_mode || (tSession.paperMode ? "paper" : "live")) !== mode)) {
          continue;
        }
        if (!tSession) {
          isOrphaned = true;
          orphanReason = `Session ${trade.sessionId} not found`;
        } else if (!tSession.running && tSession.id !== this.currentSessionId) {
          isOrphaned = true;
          orphanReason = `Session ${trade.sessionId} is no longer running`;
        }
      } else {
        if (this.engineMode) continue;
        const STALE_THRESHOLD_MS = 24 * 60 * 60 * 1000;
        const entryTime = trade.entry_ts
          ? new Date(trade.entry_ts).getTime()
          : 0;
        if (Date.now() - entryTime > STALE_THRESHOLD_MS) {
          isOrphaned = true;
          orphanReason = `Trade exceeded stale threshold (Entry: ${trade.entry_ts})`;
        }
      }

      if (isOrphaned) {
        (trade as any).orphanReason = orphanReason;
        potentialOrphans.push(trade);
        continue;
      }

      // Offline Breach Detection for paper trades in the current session
      // SRE: Re-verify that the trade still belongs to this session and hasn't been reconciled out
      if (
        mode === "paper" &&
        trade.sessionId === this.currentSessionId &&
        !(trade as any).reconciled_out
      ) {
        const currentPrice = await this.tradingSessionService.fetchTickerPrice(
          trade.symbol,
        );
        if (currentPrice) {
          const side = trade.direction.toUpperCase();
          const sl = Number(trade.current_sl || 0);
          const tp = Number(trade.tp || 0);

          let breached = false;
          let reason = EXIT_REASONS.AUTO_RECONCILED_EXIT;

          if (side === "LONG") {
            if (sl > 0 && currentPrice <= sl) {
              breached = true;
              reason = EXIT_REASONS.AUTO_RECONCILED_SL;
            } else if (tp > 0 && currentPrice >= tp) {
              breached = true;
              reason = EXIT_REASONS.AUTO_RECONCILED_TP;
            }
          } else {
            if (sl > 0 && currentPrice >= sl) {
              breached = true;
              reason = EXIT_REASONS.AUTO_RECONCILED_SL;
            } else if (tp > 0 && currentPrice <= tp) {
              breached = true;
              reason = EXIT_REASONS.AUTO_RECONCILED_TP;
            }
          }

          if (breached) {
            this.logger.warn(
              `Resumed trade ${trade.symbol} breached SL/TP during downtime. Auto-closing at ${currentPrice}.`,
            );
            await this.logMessage(
              `Resumed trade ${trade.symbol} breached SL/TP during downtime. Auto-closed at ${currentPrice} (${reason}).`,
              "warn",
            );
            const pnl = roundEight(
              side === "LONG"
                ? (currentPrice - Number(trade.entry_price)) * Number(trade.qty)
                : (Number(trade.entry_price) - currentPrice) *
                    Number(trade.qty),
            );

            // Map reason to specific terminal status
            let terminalStatus: any = "CLOSED";
            if (reason === EXIT_REASONS.AUTO_RECONCILED_SL)
              terminalStatus = "CLOSED_SL";
            else if (reason === EXIT_REASONS.AUTO_RECONCILED_TP)
              terminalStatus = "CLOSED_TP";

            const updatedTrade = {
              ...trade,
              status: terminalStatus,
              exit_ts: new Date(),
              exit_price: currentPrice,
              pnl,
              exit_reason: reason,
              is_reconciliation: true,
            };

            // SRE: Accumulate PnL directly on the session instance during the loop
            // to ensure multiple breaches are correctly reflected in the final balance.
            session.balance = roundEight(Number(session.balance) + pnl);

            await this.saveTradeAtomic(updatedTrade, Number(session.balance));
            (trade as any).reconciled_out = true;
            recalculationNeeded = true;
          }
        }
      }
    }

    const sessionOpenTrades = openTrades.filter(
      (t) =>
        t.sessionId === this.currentSessionId && !(t as any).reconciled_out,
    );

    // Fetch current global balance to ensure risk engine uses real-time account state
    const currentSettings = await this.settingsRepository.findOne({
      where: { id: "default" },
    });
    const currentGlobalBalance = currentSettings
      ? mode === "paper"
        ? Number(currentSettings.paper_balance)
        : mode === "testnet"
          ? Number(currentSettings.testnet_balance)
          : Number(currentSettings.live_balance)
      : mode === "paper"
        ? config.paper_starting_balance || 10000
        : mode === "testnet"
          ? (config as any).testnet_starting_balance
          : config.live_starting_balance;

    this.logger.log(
      `[Lifecycle] Starting session ${this.currentSessionId} in ${mode} mode. Detected starting balance: ${currentGlobalBalance}`,
    );

    // Update global log levels based on session config
    updateLogLevels(!!config.debug_mode);

    // BOLT: Set binance client before reconciliation so fetchPosition works
    this.tradingSessionService.setBinanceClient(
      binanceClient,
      mode === "paper",
    );

    // 2. Reconciliation: Verify and Process Potential Orphans and Active Trades
    // Reconcile open trades with actual exchange positions
    let startupOrdersBySymbol: Map<string, any[]> | undefined;
    let verificationBaseline: Map<string, number> | undefined;
    let startupPositionsSeed: { symbol: string; amount: number; entryPrice: number }[] = [];
    let startupOrderSymbols: string[] = [];
    let reconciledBalance = currentGlobalBalance;
    let reconciledAnyBalanceChange = false;
    let reconciledAnyConfirmedTrade = false;
    const reconciledSessionIds = new Set<string>();
    if (this.currentSessionId) {
      reconciledSessionIds.add(this.currentSessionId);
    }

    if (mode !== "paper" && binanceClient) {
      try {
        // PERF: Optimization - If we have a very small number of session trades, fetch them individually to save weight.
        // positionInformationV3 (all) = 5 weight, but fetches ALL symbols.
        // positionInformationV3 (symbol) = 5 weight, but only returns 1.
        // currentAllOpenOrders (all) = 40 weight.
        // currentAllOpenOrders (symbol) = 1 weight.

        const tradesToVerify = [...sessionOpenTrades, ...potentialOrphans];
        const uniqueSymbols = Array.from(
          new Set(tradesToVerify.map((t) => t.symbol)),
        );

        // Smart Hybrid Audit:
        // Position info: Bulk fetchAllPositions() costs 5 weight total regardless of symbol count,
        // whereas per-symbol fetchPosition() costs 5 weight per symbol. So for uniqueSymbols.length >= 2,
        // bulk position fetching saves 5 * (N - 1) API weight.
        // Open orders: Targeted fetchOpenOrders() costs 2 weight per symbol (1 standard + 1 algo),
        // whereas bulk fetchAllOpenOrders() costs 60 weight (40 standard + 20 algo).
        this.logger.log(
          `[Reconciliation] Starting audit for ${uniqueSymbols.length} symbols. Mode: HYBRID`,
        );

        let activeExPositions: any[] = [];
        let allOpenOrders: any[] = [];

        // 1. Positions: Bulk fetch if >= 2 symbols (5 weight total vs 5*N weight)
        // Live needs the account-wide startup baseline even with zero or one
        // tracked trade. Keep reconciliation/adoption scoped to tracked symbols.
        if (mode === 'live' || uniqueSymbols.length >= 2) {
          this.logger.debug(
            `[Reconciliation] Dispatching bulk positionInformationV3 (Weight: 5) for ${uniqueSymbols.length} symbols`,
          );
          const allExchangePositions =
            await this.tradingSessionService.fetchAllPositions();
          if (mode === 'live' && !this.tradingSessionService.sessionState.isRateLimited?.(0.95)
              && allExchangePositions.every(p => p.symbol && String(p.positionAmt ?? '').trim() !== '' && Number.isFinite(Number(p.positionAmt))
                && (!p.positionSide || p.positionSide === 'BOTH'))) {
            verificationBaseline = new Map(allExchangePositions
              .filter(p => Number(p.positionAmt) !== 0)
              .map(p => [p.symbol, Number(p.positionAmt)]));
          }
          const targetSymbolSet = new Set(uniqueSymbols);
          activeExPositions = allExchangePositions.filter(
            (p) => targetSymbolSet.has(p.symbol) && Math.abs(parseFloat(p.positionAmt)) > 0,
          );
        } else if (uniqueSymbols.length === 1) {
          this.logger.debug(
            `[Reconciliation] Dispatching targeted positionInformationV3 (Weight: 5) for ${uniqueSymbols[0]}`,
          );
          const pos = await this.orderManager.fetchPosition(uniqueSymbols[0], {
            forceFresh: true,
          });
          if (pos && Math.abs(parseFloat(pos.positionAmt)) > 0) {
            activeExPositions.push(pos);
          }
        }

        // 2. Open Orders: Bulk if > 20 symbols, targeted if <= 20 symbols
        if (uniqueSymbols.length > 20) {
          this.logger.debug(
            `[Reconciliation] Dispatching bulk currentAllOpenOrders & currentAllAlgoOpenOrders (Weight: 60) for ${uniqueSymbols.length} symbols`,
          );
          allOpenOrders = await this.orderManager.fetchAllOpenOrders();
        } else {
          this.logger.debug(
            `[Reconciliation] Dispatching targeted open orders (currentAllOpenOrders & currentAllAlgoOpenOrders, Weight: ${uniqueSymbols.length * 2}) for ${uniqueSymbols.length} symbols`,
          );
          for (const symbol of uniqueSymbols) {
            const orders = await this.orderManager.fetchOpenOrders(symbol);
            allOpenOrders.push(...orders);
            if (uniqueSymbols.length > 1) {
              await new Promise((resolve) => setTimeout(resolve, 100));
            }
          }
        }
        const ordersBySymbol = new Map<string, any[]>();
        for (const o of allOpenOrders) {
          const list = ordersBySymbol.get(o.symbol) || [];
          list.push(o);
          ordersBySymbol.set(o.symbol, list);
        }
        startupOrdersBySymbol = ordersBySymbol;
        startupOrderSymbols = uniqueSymbols;

        // PERF: Use Map for O(1) lookup during cross-reconciliation
        const activeExMap = new Map(
          activeExPositions.map((p) => [p.symbol, p]),
        );

        // WebSocket-First Baseline: Seed the real-time position cache with established exchange state
        for (const p of activeExPositions) {
          const amount = parseFloat(p.positionAmt);
          const entryPrice = parseFloat(p.entryPrice);
          startupPositionsSeed.push({ symbol: p.symbol, amount, entryPrice });
          this.tradingSessionService.seedRealTimePosition(
            p.symbol,
            amount,
            entryPrice,
          );
        }

        // 1. Verify and Process Potential Orphans
        for (const trade of potentialOrphans) {
          const position = activeExMap.get(trade.symbol);
          const posAmt = position ? parseFloat(position.positionAmt) : 0;
          const hasPosition = Math.abs(posAmt) > 0;

          if (hasPosition) {
            const msg = `[Reconciliation] Potential orphan ${trade.symbol} (${trade.id}) is STILL ACTIVE on exchange (Amt: ${posAmt}). Resuming instead of closing. Reason: ${(trade as any).orphanReason}`;
            this.logger.warn(msg);
            await this.logMessage(msg, "warn");

            // BOLT: Rehydrate strategy config for resumed orphans to ensure they keep updating
            // with the current session's settings.
            trade.strategy_config = {
              ...config,
              ...(trade.strategy_config || {}),
              strategy_label:
                trade.strategy_label ||
                config.strategy_label ||
                "Momentum Strategy",
            };

            // Move to sessionOpenTrades so it gets resumed
            sessionOpenTrades.push(trade);
          } else {
            const msg = `[Reconciliation] Verified: Orphan ${trade.symbol} (${trade.id}) is flat on exchange. Marking closed. Reason: ${(trade as any).orphanReason}`;
            this.logger.log(msg);
            const tickerPrice = this.orderManager.tickerCache?.getPrice(trade.symbol) || Number(trade.current_sl || trade.entry_price || 0);
            const context = await this.orderManager.recoverClosingContext(trade.symbol, trade as any, tickerPrice);
            const updates = await this.finalizeOrphanedTrade(trade, mode, context);
            await this.tradeRepository.update(trade.id, updates);
            if (trade.sessionId) reconciledSessionIds.add(trade.sessionId);
            recalculationNeeded = true;

            if (updates.status !== "CLOSED_ORPHANED" || Number(updates.pnl || 0) !== 0) {
              reconciledAnyConfirmedTrade = true;
              const prevBalForDelta = Number.isFinite(reconciledBalance) ? reconciledBalance : currentGlobalBalance;
              const prevTradePnl = Number(trade.pnl || 0);
              const pnlDelta = roundEight(Number(updates.pnl || 0) - prevTradePnl);
              if (Number.isFinite(prevBalForDelta) && pnlDelta !== 0) {
                reconciledBalance = roundEight(prevBalForDelta + pnlDelta);
                reconciledAnyBalanceChange = true;
              }
              const reconMsg = `[Lifecycle] Reconciled exchange closure for ${trade.symbol} (${trade.id}): PnL ${updates.pnl} USDT, Exit ${updates.exit_price}, Reason: RECONCILIATION (${updates.exit_reason})`;
              this.logger.log(reconMsg);
              await this.logMessage(reconMsg, "info");

              if (this.balanceHistoryRepository && typeof this.balanceHistoryRepository.create === "function" && typeof this.balanceHistoryRepository.save === "function") {
                try {
                  const snapshot = this.balanceHistoryRepository.create({
                    timestamp: updates.exit_ts instanceof Date ? updates.exit_ts : new Date(),
                    balance: Number.isFinite(reconciledBalance) ? reconciledBalance : currentGlobalBalance,
                    pnl: roundEight(Number(updates.pnl || 0)),
                    type: "TRADE_CLOSE",
                    sessionId: trade.sessionId || this.currentSessionId,
                    tradeId: trade.id,
                    tradingMode: mode as any,
                  });
                  await this.balanceHistoryRepository.save(snapshot);
                } catch (bhErr: any) {
                  this.logger.debug(`[Reconciliation] Failed to save balance history snapshot for ${trade.id}: ${bhErr?.message || bhErr}`);
                }
              }
            }
          }
        }

        // 2. Reconcile Active Session Trades
        for (const trade of sessionOpenTrades) {
          try {
            // SRE: Critical Check - Does the position actually exist on exchange?
            const position = activeExMap.get(trade.symbol);
            const posAmt = position ? parseFloat(position.positionAmt) : 0;
            const hasPosition = Math.abs(posAmt) > 0;

            if (!hasPosition) {
              this.logger.warn(
                `[Reconciliation] Local trade ${trade.symbol} has no corresponding exchange position. Marking as closed.`,
              );
              const tickerPrice = this.orderManager.tickerCache?.getPrice(trade.symbol) || Number(trade.current_sl || trade.entry_price || 0);
              const context = await this.orderManager.recoverClosingContext(trade.symbol, trade as any, tickerPrice);
              const updates = await this.finalizeOrphanedTrade(trade, mode, context);
              await this.tradeRepository.update(trade.id, updates);
              if (trade.sessionId) reconciledSessionIds.add(trade.sessionId);
              if (updates.status !== "CLOSED_ORPHANED" || Number(updates.pnl || 0) !== 0) {
                reconciledAnyConfirmedTrade = true;
                const prevBalForDelta = Number.isFinite(reconciledBalance) ? reconciledBalance : currentGlobalBalance;
                const prevTradePnl = Number(trade.pnl || 0);
                const pnlDelta = roundEight(Number(updates.pnl || 0) - prevTradePnl);
                if (Number.isFinite(prevBalForDelta) && pnlDelta !== 0) {
                  reconciledBalance = roundEight(prevBalForDelta + pnlDelta);
                  reconciledAnyBalanceChange = true;
                }
                const reconMsg = `[Lifecycle] Reconciled exchange closure for ${trade.symbol} (${trade.id}): PnL ${updates.pnl} USDT, Exit ${updates.exit_price}, Reason: RECONCILIATION (${updates.exit_reason})`;
                this.logger.log(reconMsg);
                await this.logMessage(reconMsg, "info");

                if (this.balanceHistoryRepository && typeof this.balanceHistoryRepository.create === "function" && typeof this.balanceHistoryRepository.save === "function") {
                  try {
                    const snapshot = this.balanceHistoryRepository.create({
                      timestamp: updates.exit_ts instanceof Date ? updates.exit_ts : new Date(),
                      balance: Number.isFinite(reconciledBalance) ? reconciledBalance : currentGlobalBalance,
                      pnl: roundEight(Number(updates.pnl || 0)),
                      type: "TRADE_CLOSE",
                      sessionId: trade.sessionId || this.currentSessionId,
                      tradeId: trade.id,
                      tradingMode: mode as any,
                    });
                    await this.balanceHistoryRepository.save(snapshot);
                  } catch (bhErr: any) {
                    this.logger.debug(`[Reconciliation] Failed to save balance history snapshot for ${trade.id}: ${bhErr?.message || bhErr}`);
                  }
                }
              } else {
                await this.logMessage(
                  `Live position for ${trade.symbol} was not found on exchange during reconciliation. Marking as orphaned.`,
                  "warn",
                );
              }
              (trade as any).reconciled_out = true;
              recalculationNeeded = true;
              continue;
            }

            // SRE: Secondary Check - Is there any order (Entry or SL, standard or Algo) active for this trade?
            const symbolOrders = ordersBySymbol.get(trade.symbol) || [];
            const hasOrder = this.hasMatchingOrProtectiveOrder(trade, symbolOrders);

            if (!hasOrder) {
              this.logger.warn(
                `[Reconciliation] Trade ${trade.symbol} exists on exchange but has NO protection SL orders. Adoption will proceed, Watchdog will re-arm.`,
              );
            }

            // Sync local trade state with actual exchange position to ensure entry price and qty accuracy
            const exEntryPrice = parseFloat(position!.entryPrice);

            if (
              exEntryPrice > 0 &&
              Math.abs(exEntryPrice - Number(trade.entry_price)) >
                exEntryPrice * 0.0001
            ) {
              this.logger.log(
                `Syncing entry price for ${trade.symbol}: ${trade.entry_price} -> ${exEntryPrice}`,
              );
              trade.entry_price = exEntryPrice;
            }

            if (Math.abs(posAmt) !== Math.abs(Number(trade.qty))) {
              this.logger.log(
                `Syncing quantity for ${trade.symbol}: ${trade.qty} -> ${Math.abs(posAmt)}`,
              );
              trade.qty = Math.abs(posAmt);
            }
            // Update direction if mismatch (rare but safe)
            const exDir = posAmt > 0 ? "LONG" : "SHORT";
            if (trade.direction !== exDir) {
              this.logger.warn(
                `Syncing direction for ${trade.symbol}: ${trade.direction} -> ${exDir}`,
              );
              trade.direction = exDir;
            }
          } catch (innerErr) {
            this.logger.error(
              `Failed to reconcile ${trade.symbol}: ${innerErr instanceof Error ? innerErr.message : String(innerErr)}`,
            );
          }
        }

        // INVERSE RECONCILIATION: Check for exchange positions with NO local record
        const localSymbols = new Set(
          sessionOpenTrades
            .filter((t) => !(t as any).reconciled_out)
            .map((t) => t.symbol),
        );
        const ghostPositions = activeExPositions.filter(
          (p) => !localSymbols.has(p.symbol),
        );

        if (ghostPositions.length > 0) {
          const imported = await this.adoptExchangePositions(
            ghostPositions,
            mode,
            config,
            allOpenOrders,
          );
          if (imported.length > 0) {
            sessionOpenTrades.push(...imported);
            recalculationNeeded = true;
          }
        }
      } catch (e) {
        this.logger.warn(
          `Failed to fetch all positions for bulk reconciliation: ${e instanceof Error ? e.message : String(e)}`,
        );
      }
    }

    const filteredOpenTrades = sessionOpenTrades.filter(
      (t) => !(t as any).reconciled_out,
    );

    // Load initial history for TOD and period-based risk context
    // DATA-07: Load history for the current mode across all sessions to ensure risk limits are enforced after restart
    // BOLT: History must be loaded AFTER reconciliation to include newly closed orphans.
    const resumeSelectCols = [
      'trade.id',
      'trade.symbol',
      'trade.direction',
      'trade.status',
      'trade.entry_price',
      'trade.exit_price',
      'trade.qty',
      'trade.initial_sl',
      'trade.current_sl',
      'trade.tp',
      'trade.pnl',
      'trade.pnl_pct',
      'trade.realized_fee',
      'trade.funding_fee',
      'trade.entry_ts',
      'trade.exit_ts',
      'trade.sessionId',
      'trade.strategy_label',
      'trade.initial_risk_usdt',
      'trade.risk_usdt',
      'trade.max_rr_achieved',
      'trade.min_rr_achieved',
      'trade.exit_rr',
      'trade.exit_reason',
      'trade.is_reconciliation',
      'trade.is_knife',
      'trade.is_martingale',
      'trade.martingale_multiplier',
      'trade.martingale_step',
      'trade.martingale_threshold_reset',
    ];
    const resumeSelectFields = resumeSelectCols.map((c) => c.slice('trade.'.length));

    let initialHistory: TradeEntity[];
    if (typeof (this.tradeRepository as any).createQueryBuilder === 'function') {
      const histQb = (this.tradeRepository as any)
        .createQueryBuilder('trade')
        .leftJoin('trade.session', 'session');
      if (typeof histQb.select === 'function') {
        histQb.select(resumeSelectCols);
      }
      initialHistory = await histQb
        .where('trade.status IN (:...statuses)', { statuses: TERMINAL_STATUSES })
        .andWhere(
          "(session.tradingMode = :mode OR (session.tradingMode IS NULL AND session.paperMode = :isPaper))",
          { mode, isPaper: mode === 'paper' }
        )
        .orderBy('trade.exit_ts', 'DESC')
        .take(500)
        .getMany();

      // Guarantee resumed session's own recent closed trades (capped at 500, lean columns) are included
      // even when >500 newer mode-wide trades exist. Exact all-time totals are aggregated via SQL below.
      if (sessionId && this.currentSessionId && typeof this.tradeRepository.find === 'function') {
        const resumedTrades = await this.tradeRepository.find({
          select: resumeSelectFields as any,
          where: { sessionId: this.currentSessionId, status: In(TERMINAL_STATUSES as any) },
          order: { exit_ts: 'DESC' },
          take: 500,
        });
        if (Array.isArray(resumedTrades) && resumedTrades.length > 0) {
          const seenIds = new Set(initialHistory.map((t) => t.id));
          for (const rt of resumedTrades) {
            if (!seenIds.has(rt.id)) {
              initialHistory.push(rt);
              seenIds.add(rt.id);
            }
          }
        }
      }
    } else {
      const rawHistory = await this.tradeRepository.find({
        where: { status: In(TERMINAL_STATUSES as any) },
        order: { exit_ts: "DESC" },
        take: 1000,
      });

      initialHistory = rawHistory
        .filter((t) => {
          const tConfig = t.strategy_config || {};
          const tMode =
            tConfig.trading_mode ||
            (tConfig.paper_mode === false ? "live" : "paper");
          return tMode === mode;
        })
        .slice(0, 500);
    }

    // Paper mode orphan handling (Simplified verification as there is no exchange)
    if (mode === "paper") {
      for (const trade of potentialOrphans) {
        this.logger.warn(
          `[Reconciliation] Trade ${trade.symbol} (${trade.id}) is orphaned. Reason: ${(trade as any).orphanReason}. Marking as closed.`,
        );
        const updates = await this.finalizeOrphanedTrade(trade, mode);
        await this.tradeRepository.update(trade.id, updates);
        await this.logMessage(
          `Trade ${trade.symbol} was orphaned (${(trade as any).orphanReason}) and marked closed.`,
          "warn",
        );
        recalculationNeeded = true;
      }
    }

    if (recalculationNeeded) {
      const targetSids = reconciledSessionIds.size > 0
        ? Array.from(reconciledSessionIds)
        : (this.currentSessionId ? [this.currentSessionId] : []);

      for (const targetSid of targetSids) {
        if (!targetSid) continue;
        if (targetSid !== this.currentSessionId) {
          const existingTargetSession = await this.sessionRepository.findOne({ where: { id: targetSid } });
          if (!existingTargetSession) continue;
        }
        this.logger.log(
          `[Lifecycle] Triggering PnL recalculation after reconciliation for session ${targetSid}`,
        );
        const aggregation = await this.tradeRepository
          .createQueryBuilder("trade")
          .select("SUM(trade.pnl)", "sum")
          .where("trade.sessionId = :sessionId", {
            sessionId: targetSid,
          })
          .andWhere("trade.status IN (:...statuses)", {
            statuses: [...TERMINAL_STATUSES, "OPEN"],
          })
          .getRawOne();
        const realizedPnl = roundEight(Number(aggregation?.sum || 0));
        await this.sessionRepository.update(targetSid, {
          totalPnl: realizedPnl,
        });
      }
    }

    // Compute exact all-time per-strategy closed-trade aggregates in SQL on session resume
    // so sessions with >500 closed trades keep 100% accurate PnL/win-rate/counts without loading all rows into RAM.
    let resumedSessionAggregates: any[] | undefined;
    if (
      sessionId &&
      this.currentSessionId &&
      typeof (this.tradeRepository as any).createQueryBuilder === "function"
    ) {
      try {
        const aggQb = (this.tradeRepository as any)
          .createQueryBuilder("trade")
          .select("trade.strategy_label", "strategy_label")
          .addSelect("COALESCE(SUM(trade.pnl), 0)", "total_pnl")
          .addSelect("COALESCE(SUM(trade.realized_fee), 0)", "total_realized_fee")
          .addSelect("COALESCE(SUM(trade.funding_fee), 0)", "total_funding_fee")
          .addSelect(
            "SUM(CASE WHEN COALESCE(trade.is_reconciliation, false) = false THEN 1 ELSE 0 END)",
            "entry_count",
          )
          .addSelect(
            "SUM(CASE WHEN COALESCE(trade.is_reconciliation, false) = false AND trade.pnl > 0 THEN 1 ELSE 0 END)",
            "hit_count",
          )
          .where("trade.sessionId = :sessionId", { sessionId: this.currentSessionId })
          .andWhere("trade.status IN (:...statuses)", { statuses: TERMINAL_STATUSES });
        if (typeof aggQb.groupBy === "function" && typeof aggQb.getRawMany === "function") {
          const rows = await aggQb.groupBy("trade.strategy_label").getRawMany();
          if (Array.isArray(rows) && rows.length > 0) {
            resumedSessionAggregates = rows;
          }
        }
      } catch (aggErr: any) {
        this.logger.debug(
          `Resumed session SQL aggregate skipped (falling back to in-memory history): ${aggErr?.message || aggErr}`,
        );
      }
    }

    const startBalanceInput = Number.isFinite(reconciledBalance) ? reconciledBalance : currentGlobalBalance;

    // Start the actual trading engine
    await this.tradingSessionService.start(
      config,
      binanceClient,
      this.currentSessionId ?? undefined,
      initialHistory as any,
      startBalanceInput,
      filteredOpenTrades as any,
      resumedSessionAggregates,
    );

    if (mode !== "paper") {
      const liveEngineBal = Number(this.tradingSessionService.sessionState?.balanceLive || 0);
      const effectivePersistedBal = liveEngineBal > 0
        ? liveEngineBal
        : (reconciledAnyBalanceChange ? reconciledBalance : currentGlobalBalance);

      if (Number.isFinite(effectivePersistedBal) && effectivePersistedBal > 0 && Math.abs(effectivePersistedBal - Number(currentGlobalBalance || 0)) > 0.0001) {
        const updateData: any = {};
        if (mode === "testnet") updateData.testnet_balance = effectivePersistedBal;
        else if (mode === "live") updateData.live_balance = effectivePersistedBal;
        if (Object.keys(updateData).length > 0 && typeof this.settingsRepository?.update === "function") {
          await this.settingsRepository.update("default", updateData);
        }
        if (this.currentSessionId && typeof this.sessionRepository?.update === "function") {
          await this.sessionRepository.update(this.currentSessionId, { balance: effectivePersistedBal });
        }
      }

      if ((reconciledAnyConfirmedTrade || reconciledAnyBalanceChange) && this.tradingSessionService.sessionState) {
        if (!this.tradingSessionService.sessionState.lastUdsBalanceReason) {
          this.tradingSessionService.sessionState.lastUdsBalanceReason = "RECONCILIATION";
        }
        if (!this.tradingSessionService.sessionState.lastUdsBalanceUpdate) {
          this.tradingSessionService.sessionState.lastUdsBalanceUpdate = Date.now();
        }
      }
    }

    // Re-seed UDS baseline caches after sessionState.reset() so Protection Watchdog starts zero-weight
    if (mode !== "paper" && this.tradingSessionService.sessionState) {
      if (typeof startupPositionsSeed !== "undefined") {
        for (const p of startupPositionsSeed) {
          this.tradingSessionService.seedRealTimePosition(p.symbol, p.amount, p.entryPrice);
        }
      }
      if (typeof startupOrderSymbols !== "undefined" && this.tradingSessionService.sessionState.realTimeOrders) {
        for (const sym of startupOrderSymbols) {
          this.tradingSessionService.sessionState.realTimeOrders.set(sym, startupOrdersBySymbol?.get(sym) || []);
        }
      }
    }

    // CHRONOS: Replay buffered events AFTER engine is fully initialized
    // to ensure any activity during the REST snapshot phase is incorporated.
    if (mode !== "paper") {
      if (mode === 'live') this.tradingSessionService.initializeStopVerification(verificationBaseline);
      await this.tradingSessionService.replayBuffer();
    }

    this.logger.log(
      `Session ${this.currentSessionId} ${sessionId ? "restarted" : "started"} in ${mode} mode`,
    );
    await this.logMessage(
      `Session started in ${mode} mode with ${Number.isFinite(reconciledBalance) ? reconciledBalance : currentGlobalBalance} starting balance.`,
      "info",
    );

    await this.auditLog.log({
      action: sessionId ? "RESTART_SESSION" : "START_SESSION",
      resourceId: this.currentSessionId || undefined,
      actor: ip,
      ip,
      userAgent,
      details: { mode, paperMode },
    });

      return { strategyId: this.currentSessionId, status: "started" };
    } catch (startupError) {
      this.sessionRunning = false;
      this.currentSessionId = null;
      if (session?.id) {
        try {
          await this.sessionRepository.update(session.id, { running: false });
        } catch (dbErr: any) {
          this.logger.warn(
            `Failed to rollback session.running in DB for ${session.id}: ${dbErr?.message || dbErr}`,
          );
        }
      }
      if (typeof (this.tradingSessionService as any)?.rollbackStartup === "function") {
        await (this.tradingSessionService as any).rollbackStartup().catch(() => {});
      }
      throw startupError;
    }
  }

  async getUntrackedPositions() {
    return getUntrackedPositionsHelper(this as any);
  }

  async adoptPositionManually(
    symbol: string,
    strategyLabel: string,
    initialSl?: number,
    currentSl?: number,
    ip?: string,
    userAgent?: string,
  ) {
    return adoptPositionManuallyHelper(
      this as any,
      symbol,
      strategyLabel,
      initialSl,
      currentSl,
      ip,
      userAgent,
    );
  }

  @OnEvent("reconciliation.adopt_positions")
  async handleAdoptPositions(payload: { positions: any[]; orders: any[] }) {
    return handleAdoptPositionsHelper(this as any, payload);
  }

  private async finalizeOrphanedTrade(
    trade: TradeEntity,
    mode: "live" | "paper" | "testnet" | "backtest",
    contextOrPrice?: number | {
      price: number;
      reason?: string;
      realizedPnl?: number;
      commission?: number;
      exitTime?: number;
      orderId?: string;
      verifiedExchangeFill?: boolean;
    },
    contextReason?: string,
  ): Promise<Partial<TradeEntity>> {
    return finalizeOrphanedTradeHelper(trade, mode, contextOrPrice, contextReason);
  }

  private async isPositionStartedByUs(
    symbol: string,
    openOrdersOfSymbol: any[],
  ): Promise<boolean> {
    const res = await this.discoverPositionStrategy(symbol, openOrdersOfSymbol);
    return res.startedByUs;
  }

  private async discoverPositionStrategy(
    symbol: string,
    openOrdersOfSymbol: any[],
  ): Promise<{ startedByUs: boolean; strategyLabel?: string | null }> {
    return discoverPositionStrategyHelper(
      this.tradeRepository,
      symbol,
      openOrdersOfSymbol,
    );
  }

  private hasMatchingOrProtectiveOrder(
    trade: Partial<TradeEntity>,
    symbolOrders: any[],
  ): boolean {
    return hasMatchingOrProtectiveOrderHelper(trade, symbolOrders);
  }

  private async adoptExchangePositions(
    ghostPositions: any[],
    mode: string,
    config: SessionConfig | null,
    preFetchedOrders?: any[],
    bypassStartedByUsCheck = false,
    manualInitialSl?: number,
    manualCurrentSl?: number,
  ): Promise<TradeEntity[]> {
    return adoptExchangePositionsHelper(
      this as any,
      ghostPositions,
      mode,
      config,
      preFetchedOrders,
      bypassStartedByUsCheck,
      manualInitialSl,
      manualCurrentSl,
    );
  }

  private updateSessionPromiseChains: Map<string, Promise<any>> = new Map();

  async forceBackfillKlines(symbol: string, interval: string) {
    const result = await this.marketFeed.forceBackfillKlines(symbol, interval);

    const activeTrades = this.tradingSessionService?.sessionState?.activeTrades || [];
    const activeTrade = activeTrades.find(
      (t: Trade) => t.symbol === symbol && t.status === "OPEN"
    );

    if (activeTrade) {
      const config = (this.tradingSessionService?.sessionState?.config || activeTrade.strategy_config || {}) as SessionConfig;
      this.orderManager.checkExitSignals(symbol, activeTrade, config, config.scan_interval || "1m");
    }

    return {
      ...result,
      trade: activeTrade || null,
    };
  }

  async getKlinesOnDemand(params: {
    symbol: string;
    interval?: string;
    limit?: number;
    startTime?: number;
    endTime?: number;
  }) {
    return this.marketFeed.getCandlesOnDemand(params);
  }

  getMacdRanksOnDemand(params: {
    interval?: string;
    mode?: string;
    direction?: string;
    minScore?: number;
    pivotWindow?: number;
    limit?: number;
    symbols?: string[];
  }) {
    return this.marketFeed.getMacdRanksOnDemand(params);
  }

  getMtfCorrelationOnDemand(params: {
    lookback?: number;
    limit?: number;
    symbols?: string[];
  }) {
    return this.marketFeed.getMtfCorrelationOnDemand(params);
  }

  async updateSession(
    id: string,
    partialConfig: Partial<SessionConfig>,
    ip?: string,
    userAgent?: string,
    options?: { patch?: boolean; targetStrategyLabel?: string },
  ) {
    // Audit Item 13: Mutex/Promise chain to prevent race conditions during high-frequency config updates.
    // Scoped per-session to prevent global bottlenecks.
    const chain = this.updateSessionPromiseChains.get(id) || Promise.resolve();

    const next = chain
      .then(() =>
        this.executeUpdateSession(id, partialConfig, ip, userAgent, options),
      )
      .catch((e) => {
        // Log error but don't rethrow to avoid breaking the chain for subsequent updates.
        // We throw it inside a wrapper so the caller gets the error, but the chain itself recovers.
        this.logger.error(
          `Config update failed for session ${id}: ${e.message}`,
        );
        throw e;
      })
      .finally(() => {
        // Optional: clean up the map if this was the last update in the chain
      });

    this.updateSessionPromiseChains.set(
      id,
      next.catch(() => {}),
    ); // The chain itself must always be resolved for the next update
    return next;
  }

  private async executeUpdateSession(
    id: string,
    partialConfig: Partial<SessionConfig>,
    ip?: string,
    userAgent?: string,
    options?: { patch?: boolean; targetStrategyLabel?: string },
  ) {
    const queryRunner =
      this.sessionRepository.manager.connection.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    try {
      // 0. Lock Session row to serialize all updates and fetch latest state
      const session = await queryRunner.manager.findOne(SessionEntity, {
        where: { id },
        lock: { mode: "pessimistic_write" },
        select: ["id", "running", "strategyLabel", "tradingMode", "paperMode", "config"] as any,
      });

      if (!session) throw new NotFoundException("Session not found");

      const useDeepPatch = Boolean(options?.patch || options?.targetStrategyLabel);
      // Persisted running state also protects paused sessions, startup and
      // requests reaching an instance that does not own this engine.
      const activeSession = session.running === true ||
        (this.sessionRunning && this.currentSessionId === id);
      const baseLabel =
        (typeof session.config?.strategy_label === "string" &&
          session.config.strategy_label.trim()) ||
        session.strategyLabel?.trim() ||
        "Momentum Strategy";
      const targetsBase =
        !options?.targetStrategyLabel ||
        options.targetStrategyLabel.trim() === baseLabel;

      // DATA-CONSISTENCY: Block modification of starting balances while session is running
      if (activeSession && targetsBase) {
        const startingBalanceFields = [
          "paper_starting_balance",
          "testnet_starting_balance",
          "live_starting_balance",
        ];
        for (const field of startingBalanceFields) {
          const typedPartial = partialConfig as any;
          if (
            typedPartial[field] !== undefined &&
            typedPartial[field] !== session.config?.[field]
          ) {
            throw new BadRequestException(
              `Cannot modify ${field} while session is running`,
            );
          }
        }
      }

      // 1. Merge state instead of overwriting, strictly preserving the live mode and established paper mode
      const mergedBase = useDeepPatch
        ? applyConfigPatch(session.config || {}, partialConfig, {
            targetStrategyLabel: options?.targetStrategyLabel,
          })
        : {
            ...(session.config || {}),
            ...partialConfig,
          };

      const mergedConfig = {
        ...mergedBase,
        trading_mode: session.tradingMode,
        paper_mode: session.paperMode,
      };

      // Session identity is immutable until stopped, regardless of current
      // positions or whether entry monitoring is paused. Validate the merged
      // result so both shallow updates and targeted/deep patches are covered.
      if (activeSession) {
        const suppliedRootLabel = Object.prototype.hasOwnProperty.call(mergedBase, "strategy_label");
        const mergedLabel = suppliedRootLabel
          ? String(mergedBase.strategy_label ?? "").trim()
          : baseLabel;
        if (mergedLabel !== baseLabel) {
          throw new ConflictException(
            "Base strategy is locked while the session is active. Edit its parameters or add a variant instead; stop the session before replacing the base.",
          );
        }
        mergedConfig.strategy_label = baseLabel;

        // A running variant cannot be removed or renamed via a full-config
        // update. A paused variant may be detached only after it has no open
        // trades, preserving the existing safe removal workflow.
        const originalVariants = Array.isArray(session.config?.strategy_variants)
          ? session.config.strategy_variants : [];
        const nextLabels = new Set(
          (Array.isArray(mergedConfig.strategy_variants) ? mergedConfig.strategy_variants : [])
            .map((v: any) => String(v?.strategy_label || "").trim()),
        );
        const pausedLabels = new Set<string>(
          Array.isArray(session.config?.paused_strategies) ? session.config.paused_strategies : [],
        );
        const removedLabels: string[] = originalVariants
          .map((v: any) => String(v?.strategy_label || "").trim())
          .filter((label: string) => label && !nextLabels.has(label));
        for (const label of removedLabels) {
          if (session.config?.paused !== true && !pausedLabels.has(label)) {
            throw new ConflictException(
              `Variant "${label}" is running. Pause it before removing or renaming it.`,
            );
          }
          const activeTrades = this.currentSessionId === id
            ? this.tradingSessionService.getActiveTradesRaw?.() || [] : [];
          if (activeTrades.some(t => t.strategy_label === label) ||
              await queryRunner.manager.count(TradeEntity, {
                where: { sessionId: id, status: "OPEN", strategy_label: label },
              }) > 0) {
            throw new ConflictException(
              `Variant "${label}" has open trades. Close its positions before removing or renaming it.`,
            );
          }
        }
      }

      // Force consistency on update
      if (
        mergedConfig.trading_mode === "testnet" ||
        mergedConfig.trading_mode === "live"
      ) {
        mergedConfig.paper_mode = false;
      } else {
        mergedConfig.paper_mode = true;
      }

      // 2. Deep validation of full merged config
      // SEC-01: Re-apply DTO-level validation on the merged object to ensure data integrity
      // SENTINEL: Enforce whitelist and forbidNonWhitelisted to prevent arbitrary parameter injection/pollution
      const configInstance = plainToInstance(SessionConfig, mergedConfig);
      const errors = await validate(configInstance, { whitelist: true, forbidNonWhitelisted: true });
      if (errors.length > 0) {
        // SENTINEL: Extract non-sensitive metadata from validation errors for reporting
        const detailedErrors = formatValidationErrors(errors);
        // SENTINEL: Sanitize validation errors to mask 'value' fields containing sensitive inputs
        const sanitizedErrors = sanitize(errors);
        this.logger.warn(
          `Validation failed for merged config: ${JSON.stringify(sanitizedErrors)}`,
        );
        throw new BadRequestException({
          message: "Invalid configuration parameters",
          detail: detailedErrors,
        });
      }

      this.validateConfig(configInstance);

      // 3. Save updated config
      this.logger.log(
        `[Config Persistence] Saving updated config for session ${id}: frequency_shaping=${mergedConfig.frequency_shaping_enabled}, max_24h=${mergedConfig.max_trades_24h}, jitter=${mergedConfig.trades_jitter_pct}, spacing=${mergedConfig.min_trade_interval_min}`,
      );
      await queryRunner.manager.update(SessionEntity, id, {
        config: mergedConfig,
      });

      await queryRunner.commitTransaction();

      // 4. If this is the active session, hot-reload the config in the engine
      if (this.sessionRunning && this.currentSessionId === id) {
        updateLogLevels(!!mergedConfig.debug_mode);
        this.tradingSessionService.updateConfig(mergedConfig as SessionConfig);
      }

      await this.auditLog.log({
        action: "UPDATE_SESSION_CONFIG",
        resourceId: id,
        actor: ip,
        ip,
        userAgent,
        details: useDeepPatch
          ? {
              partialConfig,
              patch: true,
              targetStrategyLabel: options?.targetStrategyLabel || null,
            }
          : { partialConfig },
      });

      return { status: "updated", config: mergedConfig };
    } catch (error) {
      await queryRunner.rollbackTransaction();
      this.logger.error(
        `Transaction rolled back: Failed to update session ${id}: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw error;
    } finally {
      await queryRunner.release();
    }
  }

  async updateTradeConfig(
    id: string,
    dto: {
      current_sl?: number;
      live_rr_sequence?: number[];
      exit_rr_sequence?: number[];
      strategy_config?: Record<string, any>;
    },
    ip?: string,
    userAgent?: string,
  ) {
    // 1. Fetch trade entity
    const trade = await this.tradeRepository.findOne({
      where: [{ id }, { symbol: id, status: "OPEN" as any }] as any,
    });

    if (!trade) {
      throw new NotFoundException(`Active trade ${id} not found`);
    }

    if (trade.status !== "OPEN") {
      throw new BadRequestException("Can only update open trades");
    }

    const session = await this.sessionRepository.findOne({
      where: { id: trade.sessionId || undefined },
      select: ["id", "tradingMode", "paperMode", "config"],
    } as any);

    if (!session) {
      throw new NotFoundException(`Session ${trade.sessionId} not found`);
    }

    const mode = session.tradingMode || (session.paperMode ? "paper" : "live");
    const isPaper = mode === "paper";

    // 2. Perform Stop-Loss Exchange Modification if requested
    let finalSl = trade.current_sl;
    if (dto.current_sl !== undefined && dto.current_sl !== null && dto.current_sl !== trade.current_sl) {
      const newSl = Number(dto.current_sl);
      if (isNaN(newSl) || newSl <= 0) {
        throw new BadRequestException("Invalid stop loss price");
      }

      if (isPaper) {
        finalSl = newSl;
      } else {
        const engineTrade = this.tradingSessionService.getTrade(trade.id);
        if (!engineTrade) {
          throw new BadRequestException("Active trade not loaded in trading engine");
        }

        // Use standard OrderManager updateStopLoss replacement sequence
        const res = await this.orderManager.updateStopLoss(engineTrade, newSl, trade.current_sl);
        if (!res.success) {
          throw new BadRequestException("Exchange failed to replace stop loss order");
        }
        finalSl = res.price || newSl;
      }
    }

    // 3. Validate Strategy Configuration overrides (if provided) to prevent parameter injection / Stored XSS
    if (dto.strategy_config) {
      const inputInstance = plainToInstance(SessionConfig, dto.strategy_config);
      for (const key of Object.keys(inputInstance)) {
        if (!Object.prototype.hasOwnProperty.call(dto.strategy_config, key)) {
          delete (inputInstance as any)[key];
        }
      }
      const errors = await validate(inputInstance, { whitelist: true, forbidNonWhitelisted: true, skipMissingProperties: true });
      if (errors.length > 0) {
        const detailedErrors = formatValidationErrors(errors);
        this.logger.warn(`Trade strategy_config input validation failed: ${JSON.stringify(detailedErrors)}`);
        throw new BadRequestException({
          message: "Invalid trade strategy configuration overrides",
          detail: detailedErrors,
        });
      }
    }

    // Merge Strategy Configuration overrides (MACD Fade, Supertrend, etc.)
    const strategyConfig = this.deepMerge(
      trade.strategy_config || {},
      dto.strategy_config || {}
    );

    if (dto.strategy_config) {
      // Re-validate structural dependencies and bounds constraints on the fully merged trade strategy configuration
      const mergedInstance = plainToInstance(SessionConfig, strategyConfig);
      this.validateConfig(mergedInstance);
    }

    // SENTINEL: Validate profit-locking sequences to prevent CPU Denial of Service (DoS) and data integrity issues
    const finalLiveSeq = dto.live_rr_sequence !== undefined ? dto.live_rr_sequence : (trade.live_rr_sequence || session.config?.live_rr_sequence || []);
    const finalExitSeq = dto.exit_rr_sequence !== undefined ? dto.exit_rr_sequence : (trade.exit_rr_sequence || session.config?.exit_rr_sequence || []);

    if (finalLiveSeq.length > 10 || finalExitSeq.length > 10) {
      throw new BadRequestException("Risk-to-Reward sequences cannot exceed 10 elements");
    }

    const tpMode = strategyConfig.tp_mode || session.config?.tp_mode || "fixed";
    if (tpMode === "exp_rr_seq" || tpMode === "exp_rr_seq_switch") {
      if (finalLiveSeq.length === 0) {
        throw new BadRequestException("Live RR sequence is required for Exponential RR mode");
      }
      if (finalLiveSeq.length !== finalExitSeq.length) {
        throw new BadRequestException("Exit RR sequence must match Live RR sequence length");
      }
    } else {
      if (finalLiveSeq.length !== finalExitSeq.length) {
        throw new BadRequestException("Exit RR sequence must match Live RR sequence length");
      }
    }

    // 4. Update dynamic variables
    trade.current_sl = finalSl;
    if (dto.live_rr_sequence) {
      trade.live_rr_sequence = dto.live_rr_sequence;
    }
    if (dto.exit_rr_sequence) {
      trade.exit_rr_sequence = dto.exit_rr_sequence;
    }
    trade.strategy_config = strategyConfig;
    trade.updated_at = new Date();

    // Preserve local and database states
    await this.tradeRepository.save(trade);

    // 5. Hot-reload to the active engine state
    const engineTrade = this.tradingSessionService.getTrade(trade.id);
    if (engineTrade) {
      engineTrade.current_sl = finalSl;
      if (dto.live_rr_sequence) {
        engineTrade.live_rr_sequence = dto.live_rr_sequence;
      }
      if (dto.exit_rr_sequence) {
        engineTrade.exit_rr_sequence = dto.exit_rr_sequence;
      }
      engineTrade.strategy_config = strategyConfig;

      // Trigger immediate trailing stop evaluation for instant live trade updates
      const currentPrice = (await this.tradingSessionService.fetchTickerPrice(engineTrade.symbol)) || engineTrade.mark_price || engineTrade.last_price;
      if (currentPrice && currentPrice > 0) {
        this.tradingSessionService.checkTrailingStop(engineTrade.symbol, currentPrice, strategyConfig as any).catch(err => {
          this.logger.warn(`Immediate checkTrailingStop failed for ${engineTrade.symbol}: ${err instanceof Error ? err.message : String(err)}`);
        });
      }

      // Seed update to WS clients & memory loops
      this.eventEmitter.emit(ENGINE_EVENTS.TRADE_UPDATED, { trade: engineTrade });
    }

    await this.auditLog.log({
      action: "UPDATE_TRADE_CONFIG",
      resourceId: trade.id,
      actor: ip,
      ip,
      userAgent,
      details: {
        symbol: trade.symbol,
        current_sl: dto.current_sl,
        live_rr_sequence: dto.live_rr_sequence,
        exit_rr_sequence: dto.exit_rr_sequence,
        strategy_config: dto.strategy_config,
      },
    });

    return { status: "updated", trade };
  }

  async pauseSession(paused: boolean, strategyLabel?: string, ip?: string, userAgent?: string) {
    if (!this.sessionRunning) throw new ConflictException("No session running");
    this.tradingSessionService.setPaused(paused, strategyLabel);

    if (this.currentSessionId) {
      try {
        const session = await this.sessionRepository.findOne({
          where: { id: this.currentSessionId },
        });
        if (session && session.config) {
          session.config.paused = this.tradingSessionService.sessionState.paused;
          session.config.paused_strategies = Array.from(this.tradingSessionService.sessionState.pausedStrategies || []);
          await this.sessionRepository.save(session);
        }
      } catch (e: any) {
        this.logger.error(`Failed to save paused state to session config in DB: ${e.message}`);
      }
    }

    await this.auditLog.log({
      action: paused ? "PAUSE_SESSION" : "RESUME_SESSION",
      resourceId: this.currentSessionId || undefined,
      actor: ip,
      ip,
      userAgent,
      details: strategyLabel ? { strategyLabel } : undefined,
    });

    return { status: paused ? "paused" : "resumed", strategyLabel };
  }

  async deleteSession(id: string, actor?: string, userAgent?: string) {
    // Security: Prevent deleting the active session
    const session = await this.sessionRepository.findOne({
      where: { id }, select: ["id", "running"],
    });
    if (session?.running || (this.sessionRunning && this.currentSessionId === id)) {
      throw new ConflictException(
        "Cannot delete an active trading session. Stop it first.",
      );
    }

    await this.auditLog.log({
      action: "DELETE_SESSION",
      resourceId: id,
      actor,
      ip: actor,
      userAgent,
    });

    // Manually delete session, ensuring no cascade to trades (as there is no FK link in the current entity model)
    await this.sessionRepository.delete(id);
    this.invalidateAnalyticsCaches();
    return { status: "deleted" };
  }

  async deleteOrphanedTrades(actor?: string, userAgent?: string) {
    const sessions = await this.sessionRepository.find({ select: ["id"] as any });
    const sessionIds = sessions.map((s) => s.id);

    const queryBuilder = this.tradeRepository
      .createQueryBuilder()
      .delete()
      .where("sessionId IS NULL");

    if (sessionIds.length > 0) {
      queryBuilder.orWhere("sessionId NOT IN (:...ids)", { ids: sessionIds });
    }

    const result = await queryBuilder.execute();

    await this.auditLog.log({
      action: "DELETE_ORPHANED_TRADES",
      actor,
      ip: actor,
      userAgent,
      details: { affected: result.affected },
    });

    if ((result.affected || 0) > 0) {
      this.invalidateAnalyticsCaches();
    }

    return { status: "deleted", affected: result.affected };
  }

  async getSessionConfig(id: string) {
    const mode = this.engineMode;
    const where = mode
      ? [
          { id, tradingMode: mode },
          { id, tradingMode: IsNull(), paperMode: mode === "paper" },
        ]
      : { id };
    const session = await this.sessionRepository.findOne({
      where: where as any,
      select: ["id", "tradingMode", "paperMode", "strategyLabel", "config"] as any,
    });
    if (!session) {
      throw new NotFoundException("Session not found");
    }
    const fallbackMode = session.tradingMode || (session.paperMode === false ? "live" : "paper");
    const fallbackPaper = fallbackMode === "paper";
    return {
      id: session.id,
      config: {
        ...(session.config || {}),
        scan_interval: session.config?.scan_interval || "5m",
        trading_mode: session.config?.trading_mode || fallbackMode,
        strategy_label: session.config?.strategy_label || session.strategyLabel || "Momentum Strategy",
        paper_mode: session.config?.paper_mode ?? fallbackPaper,
      },
    };
  }

  async listSessions(limit?: number, includeCounts = false, compact = false) {
    // WISP OPTIMIZATION: Sparse column selection prevents loading unused columns, while adaptive limits + SQL counts avoid truncating older sessions or over-fetching.
    // When compact=true and limit > 3, only the 3 newest sessions pull full JSONB config (for active session, Resume Last Session, and recent promotion lookups);
    // older sessions extract only lightweight summary keys in SQL to avoid Postgres TOAST reads and multi-MB JSONB transfers.
    const takeLimit = typeof limit === "number" && limit > 0 ? Math.min(limit, 500) : 20;
    const FULL_CONFIG_HEAD = 3;

    const mode = this.engineMode;
    const where = mode ? [{ tradingMode: mode }, { tradingMode: IsNull(), paperMode: mode === "paper" }] : undefined;

    let findPromise: Promise<any[]>;
    if (
      compact &&
      takeLimit > FULL_CONFIG_HEAD &&
      typeof (this.sessionRepository as any).createQueryBuilder === "function"
    ) {
      const headPromise = this.sessionRepository.find({
        ...(where ? { where } : {}),
        select: [
          "id",
          "running",
          "paperMode",
          "tradingMode",
          "balance",
          "totalPnl",
          "strategyLabel",
          "startTime",
          "endTime",
          "config",
        ] as any,
        order: { startTime: "DESC" },
        take: FULL_CONFIG_HEAD,
      });

      const tailQb = this.sessionRepository
        .createQueryBuilder("session")
        .select("session.id", "id")
        .addSelect("session.running", "running")
        .addSelect("session.paperMode", "paperMode")
        .addSelect("session.tradingMode", "tradingMode")
        .addSelect("session.balance", "balance")
        .addSelect("session.totalPnl", "totalPnl")
        .addSelect("session.strategyLabel", "strategyLabel")
        .addSelect("session.startTime", "startTime")
        .addSelect("session.endTime", "endTime")
        .addSelect("session.config->>'scan_interval'", "cfg_scan_interval")
        .addSelect("session.config->>'trading_mode'", "cfg_trading_mode")
        .addSelect("session.config->>'strategy_label'", "cfg_strategy_label")
        .addSelect("session.config->>'paper_mode'", "cfg_paper_mode")
        .addSelect(
          "COALESCE((SELECT jsonb_agg(jsonb_build_object('strategy_label', v->>'strategy_label')) FROM jsonb_array_elements(CASE WHEN jsonb_typeof(session.config->'strategy_variants') = 'array' THEN session.config->'strategy_variants' ELSE '[]'::jsonb END) AS v WHERE v ? 'strategy_label'), '[]'::jsonb)",
          "cfg_variant_labels",
        );
      if (where) tailQb.where(where);
      const tailPromise = tailQb
        .orderBy("session.startTime", "DESC")
        .offset(FULL_CONFIG_HEAD)
        .limit(takeLimit - FULL_CONFIG_HEAD)
        .getRawMany()
        .then((rows: any[]) =>
          (rows || []).map((r) => {
            const rawVariants = Array.isArray(r.cfg_variant_labels)
              ? r.cfg_variant_labels
              : typeof r.cfg_variant_labels === "string"
                ? (() => {
                    try {
                      const parsed = JSON.parse(r.cfg_variant_labels);
                      return Array.isArray(parsed) ? parsed : [];
                    } catch {
                      return [];
                    }
                  })()
                : [];
            const cfgPaperMode =
              r.cfg_paper_mode === "true" || r.cfg_paper_mode === true
                ? true
                : r.cfg_paper_mode === "false" || r.cfg_paper_mode === false
                  ? false
                  : undefined;
            return {
              id: r.id,
              running: Boolean(r.running),
              paperMode: Boolean(r.paperMode),
              tradingMode: r.tradingMode ?? null,
              balance: r.balance,
              totalPnl: r.totalPnl,
              strategyLabel: r.strategyLabel ?? null,
              startTime: r.startTime,
              endTime: r.endTime ?? null,
              _configTrimmed: true,
              config: {
                ...(r.cfg_scan_interval ? { scan_interval: r.cfg_scan_interval } : {}),
                ...(r.cfg_trading_mode ? { trading_mode: r.cfg_trading_mode } : {}),
                ...(r.cfg_strategy_label ? { strategy_label: r.cfg_strategy_label } : {}),
                ...(cfgPaperMode !== undefined ? { paper_mode: cfgPaperMode } : {}),
                ...(rawVariants.length > 0 ? { strategy_variants: rawVariants } : {}),
              },
            };
          }),
        );

      findPromise = Promise.all([headPromise, tailPromise])
        .then(([head, tail]) => [...(head || []), ...(tail || [])])
        .catch(() =>
          this.sessionRepository.find({
            ...(where ? { where } : {}),
            select: [
              "id",
              "running",
              "paperMode",
              "tradingMode",
              "balance",
              "totalPnl",
              "strategyLabel",
              "startTime",
              "endTime",
              "config",
            ] as any,
            order: { startTime: "DESC" },
            take: takeLimit,
          }),
        );
    } else {
      findPromise = this.sessionRepository.find({
        ...(where ? { where } : {}),
        select: [
          "id",
          "running",
          "paperMode",
          "tradingMode",
          "balance",
          "totalPnl",
          "strategyLabel",
          "startTime",
          "endTime",
          "config",
        ] as any,
        order: { startTime: "DESC" },
        take: takeLimit,
      });
    }

    let countPromise: Promise<any> = Promise.resolve(null);
    if (includeCounts && typeof (this.sessionRepository as any).createQueryBuilder === "function") {
      const counts = this.sessionRepository.createQueryBuilder("session");
      if (where) counts.where(where);
      countPromise = counts
        .select("COUNT(*)", "total")
        .addSelect("SUM(CASE WHEN (session.tradingMode = 'paper' OR (session.tradingMode IS NULL AND session.paperMode = true)) THEN 1 ELSE 0 END)", "paper")
        .addSelect("SUM(CASE WHEN session.tradingMode = 'testnet' THEN 1 ELSE 0 END)", "testnet")
        .addSelect("SUM(CASE WHEN (session.tradingMode = 'live' OR (session.tradingMode IS NULL AND session.paperMode = false)) THEN 1 ELSE 0 END)", "live")
        .getRawOne()
        .catch(() => null);
    }

    const [sessions, countRow] = await Promise.all([findPromise, countPromise]);

    const normalized = (sessions || []).map(session => {
      const fallbackMode = session.tradingMode || (session.paperMode === false ? "live" : "paper");
      const fallbackPaper = fallbackMode === "paper";
      session.config = {
        ...(session.config || {}),
        scan_interval: session.config?.scan_interval || "5m",
        trading_mode: session.config?.trading_mode || fallbackMode,
        strategy_label: session.config?.strategy_label || session.strategyLabel || "Momentum Strategy",
        paper_mode: session.config?.paper_mode ?? fallbackPaper
      };
      return session;
    });

    if (!includeCounts) {
      return normalized;
    }

    const totalCount = countRow ? (Number(countRow.total ?? 0) || 0) : normalized.length;
    const sessionCounts = countRow
      ? {
          total: totalCount,
          paper: Number(countRow.paper ?? 0) || 0,
          testnet: Number(countRow.testnet ?? 0) || 0,
          live: Number(countRow.live ?? 0) || 0,
        }
      : {
          total: normalized.length,
          paper: normalized.filter(s => (s.tradingMode || (s.paperMode === false ? "live" : "paper")) === "paper").length,
          testnet: normalized.filter(s => s.tradingMode === "testnet").length,
          live: normalized.filter(s => (s.tradingMode || (s.paperMode === false ? "live" : "paper")) === "live").length,
        };

    return {
      sessions: normalized,
      totalCount,
      sessionCounts,
    };
  }

  async stopSession(ip?: string, userAgent?: string) {
    if (this.startingSession) throw new ConflictException("Session is still starting");
    if (!this.sessionRunning || !this.currentSessionId) {
      throw new ConflictException("No session running");
    }

    const sessionId = this.currentSessionId;

    await this.sessionRepository.update(sessionId, {
      running: false,
      endTime: new Date(),
    });

    // Stop the actual trading engine
    await this.tradingSessionService.stop();

    // Reset log levels to default when session stops
    updateLogLevels(false);

    // Flush any pending logs before session ends
    await this.flushLogQueue();

    this.logger.log(`Stopping trading session.`);
    this.sessionRunning = false;
    this.currentSessionId = null;

    await this.auditLog.log({
      action: "STOP_SESSION",
      resourceId: sessionId,
      actor: ip,
      ip,
      userAgent,
    });

    return { status: "stopped" };
  }

  async getStatus(includeLogs = false) {
    if (!this.currentSessionId) {
      const activeSession = await this.sessionRepository.findOne({
        where: { running: true },
        order: { startTime: "DESC" },
      });
      if (activeSession) {
        this.currentSessionId = activeSession.id;
        this.sessionRunning = true;
      } else {
        // No active session, but we want to return the last known state and global balance
        const lastSession = await this.sessionRepository.findOne({
          where: this.engineMode ? { tradingMode: this.engineMode } : {},
          order: { startTime: "DESC" },
        });
        const settings = await this.settingsRepository.findOne({
          where: { id: "default" },
        });

        // Determine which balance to show based on last session mode, defaulting to paper
        const mode =
          this.engineMode || lastSession?.tradingMode ||
          (lastSession?.paperMode === false ? "live" : "paper");
        let balance = 10000;
        if (settings) {
          if (mode === "paper") balance = Number(settings.paper_balance);
          else if (mode === "testnet")
            balance = Number(settings.testnet_balance);
          else if (mode === "live") balance = Number(settings.live_balance);
        }

        const matchedLastSession =
          lastSession && (!this.engineMode || lastSession.tradingMode === this.engineMode)
            ? lastSession
            : null;

        return {
          running: false,
          balance,
          tradingMode: mode,
          paperMode: mode === "paper",
          config: matchedLastSession ? matchedLastSession.config : null,
          lastSession: matchedLastSession
            ? {
                id: matchedLastSession.id,
                strategyLabel:
                  matchedLastSession.strategyLabel ||
                  matchedLastSession.config?.strategy_label ||
                  "Previous Session",
                paperMode: matchedLastSession.paperMode,
                tradingMode: matchedLastSession.tradingMode,
                startTime: matchedLastSession.startTime,
                endTime: matchedLastSession.endTime,
                status: matchedLastSession.running ? "active" : "stopped",
                config: matchedLastSession.config,
              }
            : null,
        };
      }
    }

    const session = await this.sessionRepository.findOne({
      where: { id: this.currentSessionId },
    });
    if (!session) return { running: false };

    const engineStatus: any = this.tradingSessionService.getStatus();
    const activeTrades = engineStatus.activeTrades?.length
      ? engineStatus.activeTrades
      : (
          await this.tradeRepository.find({
            where: { status: "OPEN", sessionId: session.id },
          })
        )
          .filter(
            (trade) =>
              trade.entry_price != null &&
              !isNaN(Number(trade.entry_price)) &&
              trade.qty != null &&
              !isNaN(Number(trade.qty)),
          )
          .map((t) => ({
            ...t,
            max_rr: Number(t.max_rr_achieved || 0),
            max_rr_achieved: Number(t.max_rr_achieved || 0),
          }));

    const logs = includeLogs
      ? await this.logRepository.find({
          select: ["id", "sessionId", "ts", "level", "msg"] as any,
          where: { sessionId: session.id },
          order: { ts: "DESC" },
          take: 100,
        })
      : undefined;

    const effectiveActiveTrades = engineStatus.running
      ? (engineStatus.activeTrades || [])
      : activeTrades;
    const effectiveBalance = engineStatus.running
      ? (session.paperMode ? engineStatus.balance_paper : engineStatus.balance_live)
      : session.balance;
    const fallbackActivePnl = effectiveActiveTrades.reduce(
      (sum: number, t: any) => sum + (Number(t?.pnl) || 0),
      0,
    );
    const effectiveSlUsed = engineStatus.running
      ? (Number(engineStatus.total_risk) || 0)
      : effectiveActiveTrades.reduce(
          (sum: number, t: any) => sum + (Number(t?.risk_usdt) || 0),
          0,
        );
    const effectiveRiskPct = effectiveBalance > 0
      ? (effectiveSlUsed / effectiveBalance) * 100
      : 0;
    const effectiveEstPnlToRealize = engineStatus.running
      ? engineStatus.total_est_pnl_to_realize
      : undefined;

    return {
      running: session.running,
      paused: engineStatus.paused,
      paused_strategies: engineStatus.paused_strategies,
      strategy_gate_states: engineStatus.strategy_gate_states,
      strategyId: session.id,
      paperMode: session.paperMode,
      tradingMode: session.tradingMode,
      balance: effectiveBalance,
      realizedPnl: engineStatus.running
        ? engineStatus.realized_pnl
        : session.totalPnl,
      activePnl: engineStatus.running
        ? engineStatus.active_pnl
        : fallbackActivePnl,
      totalPnl: engineStatus.running
        ? engineStatus.total_pnl
        : (Number(session.totalPnl) || 0) + fallbackActivePnl,
      stats: engineStatus.running ? engineStatus.stats : undefined,
      variant_stats: engineStatus.running ? engineStatus.variant_stats : undefined,
      logLines: logs,
      activeTrades: effectiveActiveTrades,
      scannerResults: engineStatus.scannerResults,
      variant_opportunities: engineStatus.variant_opportunities || engineStatus.variantScannerResults || [],
      activeWindows: engineStatus.activeWindows,
      gateState: engineStatus.gateState,
      scannerPaused: engineStatus.scannerPaused,
      totalRiskPct: effectiveRiskPct,
      totalSlUsed: effectiveSlUsed,
      totalEstPnlToRealize: effectiveEstPnlToRealize,
      apiStatus: engineStatus.apiStatus,
      lastUdsBalanceReason: engineStatus.lastUdsBalanceReason ?? null,
      lastUdsBalanceTs: engineStatus.lastUdsBalanceTs ?? null,
      config: session.config,
      startTime: session.startTime,
    };
  }

  async getLogs(limit = 50) {
    // Flush any pending logs so caller sees up-to-date entries
    await this.flushLogQueue();

    let sid = this.currentSessionId;
    if (!sid) {
      const activeSession = await this.sessionRepository.findOne({
        where: { running: true },
        order: { startTime: "DESC" },
      });
      if (activeSession) {
        sid = activeSession.id;
      } else {
        const lastSession = await this.sessionRepository.findOne({
          where: {},
          order: { startTime: "DESC" },
        });
        if (lastSession) sid = lastSession.id;
      }
    }
    if (!sid) return [];

    const takeAmount = limit === 0 ? 1000 : Math.min(Math.max(limit, 1), 1000);
    const logs = await this.logRepository.find({
      select: ["id", "sessionId", "ts", "level", "msg"] as any,
      where: { sessionId: sid },
      order: { ts: "DESC" },
      take: takeAmount,
    });
    return logs;
  }

  async getHistory(
    sessionId?: string,
    limit?: number,
    includeSnapshot = false,
    cursor?: string,
    includeCounts = true,
  ) {
    return getHistoryHelper(
      this as any,
      sessionId,
      limit,
      includeSnapshot,
      cursor,
      includeCounts,
    );
  }

  async getAnalytics() {
    return getAnalyticsHelper(this as any);
  }

  private async getStartingBalanceForSession(
    sessionId: string,
  ): Promise<number | undefined> {
    return getStartingBalanceForSessionHelper(this.sessionRepository, sessionId);
  }

  async getBinanceRateLimit() {
    return this.tradingSessionService.getBinanceRateLimit();
  }

  async getTrade(idOrSymbol: string) {
    const inMemoryTrade = this.tradingSessionService.getTrade(idOrSymbol);
    if (inMemoryTrade) return inMemoryTrade;

    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(idOrSymbol);
    return this.tradeRepository.findOne({
      where: isUuid ? { id: idOrSymbol } : { symbol: idOrSymbol },
      order: { entry_ts: "DESC" },
    });
  }

  // WebSocket broadcaster
  setBroadcaster(callback: (data: any) => void) {
    this.wsBroadcaster = callback;
    this.tradingSessionService.setWsBroadcaster(callback);
  }

  // Broadcast event to WebSocket clients
  broadcastEvent(eventType: string, payload: any) {
    if (this.wsBroadcaster) {
      try {
        this.wsBroadcaster({ type: eventType, ...payload });
      } catch (err) {
        this.logger.error(
          `Broadcast error: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  // Manually close a trade
  async closeTradeManually(symbol: string, actor?: string, userAgent?: string) {
    if (!this.sessionRunning) {
      throw new ConflictException("No session running");
    }

    const result = await this.tradingSessionService.closeTradeManually(symbol);

    if (result.success && result.trade) {
      this.logger.log(`Manually closed trade ${symbol}`);

      await this.auditLog.log({
        action: "MANUAL_TRADE_CLOSE",
        resourceId: result.trade.id,
        actor,
        ip: actor,
        userAgent,
        details: { symbol, tradeId: result.trade.id },
      });
    }

    return result;
  }

  /**
   * Cleanup task for old database records (Logs and closed Trades)
   */
  private async cleanupOldData() {
    return cleanupOldDataHelper(this as any);
  }

  // BOLT OPTIMIZATION: Non-blocking asynchronous log write buffer flush
  async flushLogQueue(): Promise<void> {
    if (this.logFlushTimer) {
      clearTimeout(this.logFlushTimer);
      this.logFlushTimer = null;
    }

    if (this.isFlushingLogs || this.logWriteQueue.length === 0) return;
    this.isFlushingLogs = true;

    try {
      while (this.logWriteQueue.length > 0) {
        const batch = this.logWriteQueue.splice(0, 100);
        if (batch.length === 0) break;

        await this.logRepository.insert(batch);

        // Check if batch pruning is needed for any sessions in this batch
        const uniqueSessionIds = Array.from(new Set(batch.map((b) => b.sessionId)));
        for (const sid of uniqueSessionIds) {
          const count = this.sessionLogCounts.get(sid) || 0;
          if (count >= 2000) {
            try {
              const pruneCutoff = await this.logRepository.find({
                select: ["id"] as any,
                where: { sessionId: sid },
                order: { ts: "ASC" },
                take: 200,
              });

              if (pruneCutoff.length > 0) {
                const idsToDelete = pruneCutoff.map((l) => l.id);
                await this.logRepository.delete(idsToDelete);
                const newCount = Math.max(0, count - idsToDelete.length);
                this.sessionLogCounts.set(sid, newCount);
                this.logger.debug(
                  `Batch pruned ${idsToDelete.length} oldest logs for session ${sid}. New count: ${newCount}`,
                );
              }
            } catch (pruneErr: any) {
              this.logger.error(
                `Failed to batch prune logs for session ${sid}: ${pruneErr?.message || pruneErr}`,
              );
            }
          }
        }
      }
    } catch (err: any) {
      this.logger.error(`Failed to flush log write queue: ${err?.message || err}`);
    } finally {
      this.isFlushingLogs = false;
      if (this.logWriteQueue.length > 0 && !this.logFlushTimer) {
        this.logFlushTimer = setTimeout(() => {
          this.logFlushTimer = null;
          void this.flushLogQueue();
        }, this.LOG_FLUSH_INTERVAL_MS);
        if (this.logFlushTimer.unref) this.logFlushTimer.unref();
      }
    }
  }

  // Add log line with optional structured context
  async logMessage(
    msg: string,
    level: "info" | "warn" | "error" = "info",
    context?: {
      channel?: string;
      symbol?: string;
      tradeId?: string;
    },
  ) {
    // SENTINEL: Truncate message to prevent excessive database growth from oversized logs
    const safeMsg = typeof msg === 'string' ? msg : String(msg || '');
    const sanitizedMsg =
      safeMsg.length > 4000
        ? safeMsg.substring(0, 4000) + "... [truncated]"
        : safeMsg;

    const logId = uuid();
    const logIsoTs = new Date().toISOString();

    if (!this.currentSessionId) {
      // UX-01: Even without active sessionId, broadcast early engine logs to UI so startup transitions aren't lost
      this.broadcastEvent("log", {
        id: logId,
        msg: sanitizedMsg,
        level,
        channel: context?.channel,
        symbol: context?.symbol,
        tradeId: context?.tradeId,
        ts: logIsoTs,
      });
      return;
    }

    // Deduplicate repeating identical logs within a short timeframe (e.g. 5 seconds)
    const now = Date.now();
    const sid = this.currentSessionId;

    // Efficient hashing to prevent string allocation memory spikes
    let hash = 0;
    for (let i = 0; i < sanitizedMsg.length; i++) {
        hash = ((hash << 5) - hash) + sanitizedMsg.charCodeAt(i);
        hash |= 0;
    }
    const msgHash = hash.toString(16);

    const recentLogKey = `${sid}-${msgHash}`;
    const recentLog = this.recentLogs.get(recentLogKey);
    if (recentLog && now - recentLog.timestamp < 5000) {
        // Skip logging if identical message was sent in the last 5 seconds
        return;
    }

    // Periodically clean up the recentLogs map
    if (this.recentLogs.size > 1000) {
      for (const [key, data] of this.recentLogs.entries()) {
        if (now - data.timestamp > 5000) {
          this.recentLogs.delete(key);
        }
      }
    }

    this.recentLogs.set(recentLogKey, { hash: msgHash, timestamp: now });

    // Broadcast to UI immediately for real-time visibility with persistent ID
    this.broadcastEvent("log", {
      id: logId,
      msg: sanitizedMsg,
      level,
      channel: context?.channel,
      symbol: context?.symbol,
      tradeId: context?.tradeId,
      ts: logIsoTs,
    });

    // SENTINEL: Per-session log rate limiting (max 60 logs per minute) to prevent resource exhaustion
    const rateLimit = this.logRateLimits.get(sid) || {
      count: 0,
      resetAt: now + 60000,
    };
    if (now > rateLimit.resetAt) {
      rateLimit.count = 0;
      rateLimit.resetAt = now + 60000;
    }
    rateLimit.count++;
    this.logRateLimits.set(sid, rateLimit);

    // UX-01: Exempt critical transition, decision, SL, exit, and lifecycle events from the 60/min throttle
    const channel = context?.channel;
    const isCriticalChannel =
      channel === 'decision' ||
      channel === 'state' ||
      channel === 'sl_ratchet' ||
      channel === 'exit' ||
      channel === 'lifecycle' ||
      channel === 'watchdog' ||
      channel === 'order';

    const isCriticalLog =
      level === 'error' ||
      level === 'warn' ||
      isCriticalChannel ||
      sanitizedMsg.includes('[Decision]') ||
      sanitizedMsg.includes('[State]') ||
      sanitizedMsg.includes('[SL Ratchet]') ||
      sanitizedMsg.includes('[Exit]') ||
      sanitizedMsg.includes('[Lifecycle]') ||
      sanitizedMsg.includes('[Watchdog]');

    if (!isCriticalLog && rateLimit.count > 60) {
      if (rateLimit.count === 61) {
        this.logger.warn(
          `Log rate limit (60/min) exceeded for session ${sid}. Further routine logs suppressed.`,
        );
      }
      return;
    }

    // SENTINEL: Use in-memory counter to enforce cap (2000 logs) and avoid DB overhead
    let logCount = this.sessionLogCounts.get(sid);
    if (logCount === undefined) {
      logCount = await this.logRepository.count({ where: { sessionId: sid } });
      this.sessionLogCounts.set(sid, logCount);
    }

    if (logCount >= 2000 && level !== "error") {
      // If we already reached the cap for this session, we only keep errors
      return;
    }

    this.sessionLogCounts.set(sid, logCount + 1);

    // BOLT OPTIMIZATION: Non-blocking asynchronous log write buffer with deterministic ID
    this.logWriteQueue.push({
      id: logId,
      sessionId: this.currentSessionId,
      ts: logIsoTs,
      level,
      msg: sanitizedMsg,
    });

    if (this.logWriteQueue.length >= this.LOG_FLUSH_BATCH_SIZE) {
      void this.flushLogQueue();
    } else if (!this.logFlushTimer) {
      this.logFlushTimer = setTimeout(() => {
        this.logFlushTimer = null;
        void this.flushLogQueue();
      }, this.LOG_FLUSH_INTERVAL_MS);
      if (this.logFlushTimer.unref) this.logFlushTimer.unref();
    }
  }

  /**
   * Directly sets the binance client on the underlying trading service.
   * Useful for reconciliation before the full engine start.
   */
  setBinanceClient(client: any, paperMode: boolean) {
    this.tradingSessionService.setBinanceClient(client, paperMode);
  }

  /**
   * Proactively starts the user data stream to begin buffering events during reconciliation.
   */
  async startUds(client: any) {
    await this.tradingSessionService.startUds(client);
  }

  async resetPaperBalance(actor?: string, userAgent?: string) {
    const defaultBalance = 10000.0;

    await this.auditLog.log({
      action: "RESET_PAPER_BALANCE",
      actor,
      ip: actor,
      userAgent,
      details: { balance: defaultBalance },
    });

    await this.settingsRepository.update("default", {
      paper_balance: defaultBalance,
    });

    // Record reset in history
    await this.balanceHistoryRepository.save({
      timestamp: new Date(),
      balance: defaultBalance,
      pnl: 0,
      type: "RESET",
    });

    // If a session is running and it's paper mode, we might want to update it,
    // but usually, a reset is done when no session is active or as a hard override.
    if (this.sessionRunning) {
      const session = await this.sessionRepository.findOne({
        where: { id: this.currentSessionId! },
      });
      if (session && session.paperMode) {
        // Hot update the engine if running
        this.tradingSessionService.updatePaperBalance(defaultBalance);
      }
    }

    this.invalidateAnalyticsCaches();
    return { status: "reset", balance: defaultBalance };
  }

  async getLifetimeAnalytics(mode: "paper" | "testnet" | "live" = "paper") {
    return getLifetimeAnalyticsHelper(this as any, mode);
  }

  private deepMerge(target: any, source: any): any {
    return deepMergeConfig(target, source);
  }

  async getAvailableSymbols(includeNonUsdt = false, includeHtfCross = false) {
    const symbols = await this.marketFeed.getAvailableSymbols({ includeNonUsdt, includeHtfCross });
    const tradFiCount = symbols.filter((s) => s.assetClass === 'tradfi').length;
    return {
      symbols,
      total: symbols.length,
      tradfi_count: tradFiCount,
      crypto_count: symbols.length - tradFiCount,
      htf_cross_included: Boolean(includeHtfCross || this.tradingSessionService.sessionState?.config?.htf_ema_cross_catalog_enabled),
      cached_at: Date.now(),
    };
  }

  resetAgreementRequirement() {
    return this.tradingSessionService.resetAgreementRequirement();
  }

  private async resolveLiveBinanceCredentials(): Promise<{ apiKey: string; apiSecret: string; proxyUrl?: string } | null> {
    return resolveLiveBinanceCredentialsHelper(this.settingsRepository);
  }

  private async pickTradFiProbeSymbol(): Promise<string> {
    return pickTradFiProbeSymbolHelper(this.marketFeed);
  }

  async checkTradFiAgreementStatus() {
    return checkTradFiAgreementStatusHelper(this as any);
  }

  async signTradFiAgreement(clientIp?: string, userAgent?: string) {
    return signTradFiAgreementHelper(this as any, clientIp, userAgent);
  }

  async recordPromotionEvent(
    payload: {
      action: "promote" | "demote" | "config_change";
      strategy_label: string;
      mode: "paper" | "testnet" | "live";
      multiplier?: number;
      prev_risk_pct_per_trade?: number;
      next_risk_pct_per_trade?: number;
      prev_max_total_risk_pct?: number;
      next_max_total_risk_pct?: number;
      prev_concurrent_slots?: number;
      next_concurrent_slots?: number;
      paused_strategy?: boolean;
      applied_targets?: string[];
      source?: string;
      window_days?: number;
      note?: string;
      timestamp?: number;
      edit_count?: number;
      categories?: string[];
      changes?: Array<{
        field: string;
        label: string;
        category: "risk" | "exit" | "signals" | "scope";
        before: string;
        after: string;
      }>;
      metrics?: Record<string, any>;
    },
    clientIp?: string,
    userAgent?: string,
  ) {
    return recordPromotionEventHelper(this.auditLog, payload, clientIp, userAgent);
  }

  async getPromotionEvents(options: {
    mode?: string;
    strategyLabel?: string;
    action?: "promote" | "demote" | "config_change";
    limit?: number;
  } = {}) {
    return getPromotionEventsHelper(this.auditLog, options);
  }
}
