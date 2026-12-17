import {
  BadRequestException,
  ConflictException,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import { plainToInstance } from "class-transformer";
import { Repository } from "typeorm";
import { v4 as uuid } from "uuid";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { Session as SessionEntity } from "../models/entities/Session.entity";
import { TradeEntity } from "../models/entities/Trade.entity";
import { SessionConfig } from "../models/SessionConfig";
import { TradingSessionService } from "../engine/trading_session.service";
import { OrderManagerService } from "../engine/orderManager";
import { ENGINE_EVENTS } from "../engine/events";
import { AuditLogService } from "./audit-log.service";
import { Trade } from "../models/Trade";
import { roundEight } from "../lib/math";
import { EXIT_REASONS } from "../models/constants";

export interface SessionAdoptionContext {
  logger: Logger;
  sessionRunning: boolean;
  currentSessionId: string | null;
  adoptingSymbols: Set<string>;
  sessionRepository: Repository<SessionEntity>;
  tradeRepository: Repository<TradeEntity>;
  tradingSessionService: TradingSessionService;
  orderManager: OrderManagerService;
  eventEmitter: EventEmitter2;
  auditLog: AuditLogService;
  logMessage: (
    msg: string,
    level?: "info" | "warn" | "error",
    context?: { channel?: string; symbol?: string; tradeId?: string },
  ) => Promise<void>;
  discoverPositionStrategy: (
    symbol: string,
    openOrdersOfSymbol: any[],
  ) => Promise<{ startedByUs: boolean; strategyLabel?: string | null }>;
  isPositionStartedByUs: (
    symbol: string,
    openOrdersOfSymbol: any[],
  ) => Promise<boolean>;
  adoptExchangePositions: (
    ghostPositions: any[],
    mode: string,
    config: SessionConfig | null,
    preFetchedOrders?: any[],
    bypassStartedByUsCheck?: boolean,
    manualInitialSl?: number,
    manualCurrentSl?: number,
  ) => Promise<TradeEntity[]>;
}

export async function finalizeOrphanedTradeHelper(
  trade: TradeEntity,
  mode: "live" | "paper" | "testnet" | "backtest",
  contextOrPrice?:
    | number
    | {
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
  const ctx =
    contextOrPrice && typeof contextOrPrice === "object"
      ? contextOrPrice
      : {
          price: typeof contextOrPrice === "number" ? contextOrPrice : 0,
          reason: contextReason,
        };
  const recoveredReason = ctx.reason ?? contextReason;
  const exitPriceToUse =
    ctx.price && ctx.price > 0 ? ctx.price : Number(trade.entry_price || 0);

  const entryPx = Number(trade.entry_price || 0);
  const initSl = Number(trade.initial_sl || 0);
  const risk = Math.abs(entryPx - initSl);
  const calcQty =
    risk > 0 && Number(trade.initial_risk_usdt) > 0
      ? Number(trade.initial_risk_usdt) / risk
      : Number(trade.qty || 1);
  const initialQty = Number(trade.qty) > 0 ? Number(trade.qty) : calcQty;
  const existingFee = Number(trade.realized_fee || 0);

  let finalizedMaxRr = Number(trade.max_rr_achieved || 0);
  if (!Number.isFinite(finalizedMaxRr)) finalizedMaxRr = 0;
  let finalizedMinRr = Number(trade.min_rr_achieved || 0);
  if (!Number.isFinite(finalizedMinRr)) finalizedMinRr = 0;
  let finalizedExitRr = Number(trade.exit_rr || 0);
  if (!Number.isFinite(finalizedExitRr)) finalizedExitRr = 0;

  const isLong = String(trade.direction || "LONG").toUpperCase() === "LONG";
  if (risk > 0 && entryPx > 0) {
    const currentSl = Number(trade.current_sl || 0);
    if (currentSl > 0) {
      const slReward = isLong ? currentSl - entryPx : entryPx - currentSl;
      if (slReward > 0) {
        finalizedMaxRr = Math.max(finalizedMaxRr, slReward / risk);
      }
    }
    if (exitPriceToUse > 0) {
      const exitReward = isLong
        ? exitPriceToUse - entryPx
        : entryPx - exitPriceToUse;
      finalizedExitRr = exitReward / risk;
      if (exitReward > 0) {
        finalizedMaxRr = Math.max(finalizedMaxRr, exitReward / risk);
      }
      if (exitReward < 0) {
        finalizedMinRr = Math.min(finalizedMinRr, exitReward / risk);
      }
    }
  }

  const isExchangeVerified =
    mode !== "paper" &&
    (Boolean(ctx.verifiedExchangeFill) ||
      Boolean(
        ctx.price &&
          ctx.price > 0 &&
          recoveredReason &&
          recoveredReason !== "CLOSED_ORPHANED" &&
          recoveredReason !== EXIT_REASONS.EXCHANGE_SYNC &&
          recoveredReason !== EXIT_REASONS.EXCHANGE_SYNC_RECOVERY,
      ));

  if (isExchangeVerified) {
    const feeRate = 0.0004;
    const exitCommission =
      ctx.commission !== undefined &&
      Number.isFinite(ctx.commission) &&
      ctx.commission >= 0
        ? roundEight(ctx.commission)
        : exitPriceToUse > 0 && initialQty > 0
          ? roundEight(exitPriceToUse * initialQty * feeRate)
          : 0;
    const totalRealizedFee = roundEight(existingFee + exitCommission);
    const fundingFee = Number(trade.funding_fee || 0);
    const grossPnl =
      ctx.realizedPnl !== undefined && Number.isFinite(ctx.realizedPnl)
        ? ctx.realizedPnl
        : exitPriceToUse > 0 && entryPx > 0
          ? isLong
            ? (exitPriceToUse - entryPx) * initialQty
            : (entryPx - exitPriceToUse) * initialQty
          : 0;
    const netPnl = roundEight(grossPnl - totalRealizedFee - fundingFee);
    const notional = entryPx * initialQty;
    const pnlPct = notional > 0 ? roundEight((netPnl / notional) * 100) : 0;

    const effectiveExitReason =
      recoveredReason ||
      trade.exit_reason ||
      EXIT_REASONS.EXCHANGE_SL_OR_MANUAL;
    let terminalStatus: TradeEntity["status"] = "CLOSED";
    let exitSignalType = "EXCHANGE_MANUAL";
    if (
      effectiveExitReason.startsWith(EXIT_REASONS.SL_HIT) ||
      effectiveExitReason === EXIT_REASONS.AUTO_RECONCILED_SL ||
      effectiveExitReason === EXIT_REASONS.ENTRY_AT_OR_PAST_SL ||
      effectiveExitReason === EXIT_REASONS.ENTRY_TOO_CLOSE_TO_SL ||
      effectiveExitReason === EXIT_REASONS.SL_PLACEMENT_FAILURE
    ) {
      terminalStatus = "CLOSED_SL";
      exitSignalType = "STOP_LOSS";
    } else if (
      effectiveExitReason === EXIT_REASONS.TP_HIT ||
      effectiveExitReason === EXIT_REASONS.AUTO_RECONCILED_TP
    ) {
      terminalStatus = "CLOSED_TP";
      exitSignalType = "TAKE_PROFIT";
    } else if (effectiveExitReason === EXIT_REASONS.TRAILING_STOP) {
      terminalStatus = "CLOSED_SIGNAL";
      exitSignalType = "TRAILING_STOP";
    } else if (effectiveExitReason.startsWith(EXIT_REASONS.SIGNAL)) {
      terminalStatus = "CLOSED_SIGNAL";
      exitSignalType = "SIGNAL";
    } else if (effectiveExitReason === EXIT_REASONS.MANUAL_CLOSE) {
      terminalStatus = "CLOSED";
      exitSignalType = "MANUAL";
    }

    const exitTs =
      ctx.exitTime && Number.isFinite(ctx.exitTime) && ctx.exitTime > 0
        ? new Date(ctx.exitTime)
        : new Date();
    const exitSignalReason =
      trade.exit_signal_reason ||
      `${effectiveExitReason.replace(/_/g, " ")} at ${exitPriceToUse}`;

    return {
      status: terminalStatus,
      exit_price: exitPriceToUse,
      exit_ts: exitTs,
      is_reconciliation: Boolean(trade.is_reconciliation),
      pnl: Number.isFinite(netPnl) ? netPnl : 0,
      pnl_pct: Number.isFinite(pnlPct) ? pnlPct : 0,
      qty: initialQty,
      realized_fee: totalRealizedFee,
      max_rr_achieved: roundEight(finalizedMaxRr),
      min_rr_achieved: roundEight(finalizedMinRr),
      exit_rr: roundEight(finalizedExitRr),
      exit_reason: effectiveExitReason,
      exit_signal_type: exitSignalType,
      exit_signal_reason: exitSignalReason,
    };
  }

  // SRE: Fix History inaccuracy by not fabricating PnL for unverified or paper orphaned trades
  return {
    status: "CLOSED_ORPHANED",
    exit_price: exitPriceToUse,
    exit_ts: new Date(),
    is_reconciliation: true,
    pnl: 0,
    pnl_pct: 0,
    qty: initialQty,
    realized_fee: existingFee,
    max_rr_achieved: roundEight(finalizedMaxRr),
    exit_reason: recoveredReason || trade.exit_reason || "CLOSED_ORPHANED",
  };
}

export async function discoverPositionStrategyHelper(
  tradeRepository: Repository<TradeEntity>,
  symbol: string,
  openOrdersOfSymbol: any[],
): Promise<{ startedByUs: boolean; strategyLabel?: string | null }> {
  // 1. Is there an active open trade in our database for this symbol?
  const openTrade = await tradeRepository.findOne({
    where: { symbol, status: "OPEN" as any },
    select: ["id", "strategy_label"] as any,
  });
  if (openTrade) {
    return { startedByUs: true, strategyLabel: openTrade.strategy_label };
  }

  // 2. If no open trade, check if there are any open orders for this symbol.
  if (!openOrdersOfSymbol || openOrdersOfSymbol.length === 0) {
    return { startedByUs: false };
  }

  // Load all trades for this symbol (both open and closed) to match clientOrderIds
  const allSymbolTrades = await tradeRepository.find({
    where: { symbol },
    select: ["id", "strategy_label"] as any,
  });
  if (allSymbolTrades.length === 0) {
    return { startedByUs: false };
  }

  // Build sets and maps of possible identifiers from our trade records
  const tradeIds = new Set(allSymbolTrades.map((t) => t.id.toLowerCase()));
  const tradeIdsNoHyphens = new Set(
    allSymbolTrades.map((t) => t.id.replace(/-/g, "").toLowerCase()),
  );

  const idToStrategyMap = new Map(
    allSymbolTrades.map((t) => [t.id.toLowerCase(), t.strategy_label]),
  );
  const idNoHyphensToStrategyMap = new Map(
    allSymbolTrades.map((t) => [
      t.id.replace(/-/g, "").toLowerCase(),
      t.strategy_label,
    ]),
  );

  // Check if any open order's clientOrderId points to one of our trade IDs
  for (const order of openOrdersOfSymbol) {
    const clientOrderId = (
      order.clientOrderId ||
      order.clientAlgoId ||
      ""
    ).toLowerCase();
    if (!clientOrderId) continue;

    // Stop Loss pattern: sl-${trade.id.substring(0, 8)}
    if (clientOrderId.startsWith("sl-")) {
      const prefix = clientOrderId.substring(3, 11);
      for (const id of tradeIds) {
        if (id.startsWith(prefix)) {
          return { startedByUs: true, strategyLabel: idToStrategyMap.get(id) };
        }
      }
    }

    // Entry pattern: ent-${trade.id.replace(/-/g, '').substring(0, 20)}
    if (clientOrderId.startsWith("ent-")) {
      const prefix = clientOrderId.substring(4, 24);
      for (const idNoHyphen of tradeIdsNoHyphens) {
        if (idNoHyphen.startsWith(prefix)) {
          return {
            startedByUs: true,
            strategyLabel: idNoHyphensToStrategyMap.get(idNoHyphen),
          };
        }
      }
    }

    // Limit close pattern: cls-lim-${trade.id.replace(/-/g, '').substring(0, 16)}
    if (clientOrderId.startsWith("cls-lim-")) {
      const prefix = clientOrderId.substring(8, 24);
      for (const idNoHyphen of tradeIdsNoHyphens) {
        if (idNoHyphen.startsWith(prefix)) {
          return {
            startedByUs: true,
            strategyLabel: idNoHyphensToStrategyMap.get(idNoHyphen),
          };
        }
      }
    }

    // Other close patterns: cls-..., tp-..., sig-...
    const genericPrefixes = ["cls-", "tp-", "sig-"];
    for (const p of genericPrefixes) {
      if (
        clientOrderId.startsWith(p) &&
        !clientOrderId.startsWith("cls-lim-")
      ) {
        const prefix = clientOrderId.substring(p.length, p.length + 20);
        for (const idNoHyphen of tradeIdsNoHyphens) {
          if (idNoHyphen.startsWith(prefix)) {
            return {
              startedByUs: true,
              strategyLabel: idNoHyphensToStrategyMap.get(idNoHyphen),
            };
          }
        }
      }
    }
  }

  return { startedByUs: false };
}

export function hasMatchingOrProtectiveOrderHelper(
  trade: Partial<TradeEntity>,
  symbolOrders: any[],
): boolean {
  if (!symbolOrders || symbolOrders.length === 0) return false;
  const expectedSlPrefix = trade.id
    ? `sl-${trade.id.substring(0, 8)}`.toLowerCase()
    : "";
  const expectedCloseSide = trade.direction === "LONG" ? "SELL" : "BUY";

  return symbolOrders.some((o) => {
    const oOrderId =
      (o as any).orderId !== undefined && (o as any).orderId !== null
        ? String((o as any).orderId)
        : "";
    const oAlgoId =
      (o as any).algoId !== undefined && (o as any).algoId !== null
        ? String((o as any).algoId)
        : "";
    const oClientId = String(
      (o as any).clientOrderId || (o as any).clientAlgoId || "",
    );
    const oClientIdLower = oClientId.toLowerCase();
    const orderType = String(
      (o as any).type || (o as any).algoType || "",
    ).toUpperCase();
    const isSlType = orderType.includes("STOP") || orderType === "CONDITIONAL";
    const isReduceOrClosePos =
      (o as any).reduceOnly === true ||
      String((o as any).reduceOnly) === "true" ||
      (o as any).closePosition === true ||
      String((o as any).closePosition) === "true" ||
      (o as any).cp === true;
    const oSide = String((o as any).side || (o as any).S || "").toUpperCase();
    const sideMatchesClose = !oSide || oSide === expectedCloseSide;

    return (
      (Boolean(trade.binance_order_id) &&
        (oOrderId === String(trade.binance_order_id) ||
          oAlgoId === String(trade.binance_order_id))) ||
      (Boolean(trade.binance_stop_order_id) &&
        (oOrderId === String(trade.binance_stop_order_id) ||
          oAlgoId === String(trade.binance_stop_order_id) ||
          oClientId === String(trade.binance_stop_order_id))) ||
      (Boolean(expectedSlPrefix) &&
        oClientIdLower.startsWith(expectedSlPrefix)) ||
      (isSlType && isReduceOrClosePos && sideMatchesClose)
    );
  });
}

export async function getUntrackedPositionsHelper(ctx: SessionAdoptionContext) {
  if (!ctx.sessionRunning || !ctx.currentSessionId) {
    return { positions: [] };
  }

  const session = await ctx.sessionRepository.findOne({
    where: { id: ctx.currentSessionId },
    select: ["id", "tradingMode", "paperMode", "config"] as any,
  });
  if (!session) return { positions: [] };

  const mode = session.tradingMode || (session.paperMode ? "paper" : "live");
  if (mode === "paper") {
    return { positions: [] }; // No exchange positions in paper mode
  }

  try {
    const allExchangePositions =
      await ctx.tradingSessionService.fetchAllPositions();
    const activeExPositions = allExchangePositions.filter(
      (p) => Math.abs(parseFloat(p.positionAmt)) > 0,
    );

    const localOpenTrades = ctx.tradingSessionService.getActiveTradesRaw();
    const localSymbols = new Set(localOpenTrades.map((t) => t.symbol));

    const untracked: Array<{
      symbol: string;
      amount: number;
      entryPrice: number;
      markPrice: number;
      notional: number;
      startedByUs: boolean;
      suggestedStrategyLabel: string | null;
      currentSl: number | null;
    }> = [];
    const allOpenOrders = await ctx.orderManager.fetchAllOpenOrders();
    const ordersBySymbol = new Map<string, any[]>();
    for (const o of allOpenOrders) {
      const list = ordersBySymbol.get(o.symbol) || [];
      list.push(o);
      ordersBySymbol.set(o.symbol, list);
    }

    for (const p of activeExPositions) {
      if (!localSymbols.has(p.symbol)) {
        const qty = Math.abs(parseFloat(p.positionAmt));
        const entryPrice = parseFloat(p.entryPrice);
        const notional = qty * entryPrice;
        if (notional < 0.1) continue;

        const symOrders = ordersBySymbol.get(p.symbol) || [];
        const discovery = await ctx.discoverPositionStrategy(p.symbol, symOrders);

        const isSl = (o: any) => {
          const type = (
            (o as any).type ||
            (o as any).algoType ||
            ""
          ).toUpperCase();
          return type.includes("STOP");
        };
        const isReduce = (o: any) =>
          o.reduceOnly === true ||
          o.reduceOnly === "true" ||
          o.closePosition === true ||
          o.closePosition === "true";

        const slOrder = symOrders.find((o) => isSl(o) && isReduce(o));
        const currentSl = slOrder
          ? parseFloat(slOrder.stopPrice || slOrder.triggerPrice || "0")
          : null;

        untracked.push({
          symbol: p.symbol,
          amount: parseFloat(p.positionAmt),
          entryPrice,
          markPrice: parseFloat(p.markPrice),
          notional,
          startedByUs: discovery.startedByUs,
          suggestedStrategyLabel: discovery.strategyLabel || null,
          currentSl: currentSl && currentSl > 0 ? currentSl : null,
        });
      }
    }

    return { positions: untracked };
  } catch (e: any) {
    ctx.logger.error(`Failed to fetch untracked positions: ${e.message}`);
    throw new BadRequestException(
      `Failed to fetch untracked positions: ${e.message}`,
    );
  }
}

export async function adoptPositionManuallyHelper(
  ctx: SessionAdoptionContext,
  symbol: string,
  strategyLabel: string,
  initialSl?: number,
  currentSl?: number,
  ip?: string,
  userAgent?: string,
) {
  if (!ctx.sessionRunning || !ctx.currentSessionId) {
    throw new BadRequestException("No active trading session running");
  }

  const session = await ctx.sessionRepository.findOne({
    where: { id: ctx.currentSessionId },
    select: ["id", "tradingMode", "paperMode", "config"] as any,
  });
  if (!session) throw new NotFoundException("Active session not found");

  const mode = session.tradingMode || (session.paperMode ? "paper" : "live");
  if (mode === "paper") {
    throw new BadRequestException(
      "Cannot manually adopt exchange positions in Paper mode",
    );
  }

  const isTracked = ctx.tradingSessionService
    .getActiveTradesRaw()
    .some((t) => t.symbol === symbol);
  if (isTracked) {
    throw new ConflictException(
      `Symbol ${symbol} is already tracked by this session`,
    );
  }

  let targetConfig = session.config;
  if (strategyLabel !== (session.config.strategy_label || "Momentum Strategy")) {
    const variant = (session.config.strategy_variants || []).find(
      (v: any) => v && v.strategy_label === strategyLabel,
    );
    if (variant) {
      targetConfig = {
        ...session.config,
        ...variant,
      };
    }
  }

  try {
    const position = await ctx.orderManager.fetchPosition(symbol, {
      forceFresh: true,
    });
    if (!position || Math.abs(parseFloat(position.positionAmt)) === 0) {
      throw new NotFoundException(
        `No active position found on exchange for symbol ${symbol}`,
      );
    }

    const activeOrders = await ctx.orderManager.fetchOpenOrders(symbol, {
      forceFresh: true,
    });

    const imported = await ctx.adoptExchangePositions(
      [position],
      mode,
      targetConfig,
      activeOrders,
      true,
      initialSl,
      currentSl,
    );

    if (imported.length === 0) {
      throw new BadRequestException(`Failed to adopt position for ${symbol}`);
    }

    const t = imported[0];
    const tradeModel = plainToInstance(Trade, t);

    ctx.tradingSessionService.addTrade(tradeModel as any);
    ctx.eventEmitter.emit(ENGINE_EVENTS.TRADE_UPDATED, { trade: tradeModel });

    ctx.tradingSessionService.seedActiveTrades(
      ctx.tradingSessionService.getActiveTradesRaw(),
    );
    ctx.eventEmitter.emit(ENGINE_EVENTS.WATCHLIST_NEEDS_UPDATE);
    ctx.eventEmitter.emit(ENGINE_EVENTS.RISK_GATES_UPDATED);

    await ctx.auditLog.log({
      action: "MANUAL_POSITION_ADOPT",
      resourceId: t.id,
      actor: ip,
      ip,
      userAgent,
      details: {
        symbol,
        direction: t.direction,
        qty: t.qty,
        entryPrice: t.entry_price,
        strategyLabel,
      },
    });

    return { status: "adopted", trade: t };
  } catch (e: any) {
    ctx.logger.error(`Manual adoption failed for ${symbol}: ${e.message}`);
    if (
      e instanceof ConflictException ||
      e instanceof NotFoundException ||
      e instanceof BadRequestException
    ) {
      throw e;
    }
    throw new BadRequestException(
      `Manual adoption failed for ${symbol}: ${e.message}`,
    );
  }
}

export async function handleAdoptPositionsHelper(
  ctx: SessionAdoptionContext,
  payload: { positions: any[]; orders: any[] },
) {
  if (!ctx.sessionRunning || !ctx.currentSessionId) return;

  const session = await ctx.sessionRepository.findOne({
    where: { id: ctx.currentSessionId },
    select: ["id", "tradingMode", "paperMode", "config"] as any,
  });

  if (!session) return;
  const mode = session.tradingMode || (session.paperMode ? "paper" : "live");

  const positionsToAdopt = (payload.positions || []).filter(
    (p) => p && p.symbol && !ctx.adoptingSymbols.has(p.symbol),
  );

  if (positionsToAdopt.length === 0) {
    ctx.logger.debug(
      `[Reconciliation] All positions in adoption request are already being adopted. Skipping.`,
    );
    return;
  }

  for (const p of positionsToAdopt) {
    ctx.adoptingSymbols.add(p.symbol);
  }

  ctx.logger.warn(
    `[Reconciliation] Processing adoption request for ${positionsToAdopt.length} positions.`,
  );

  try {
    const imported = await ctx.adoptExchangePositions(
      positionsToAdopt,
      mode,
      session.config,
      payload.orders,
    );

    for (const t of imported) {
      const tradeModel = plainToInstance(Trade, t);
      ctx.tradingSessionService.addTrade(tradeModel as any);
      ctx.eventEmitter.emit(ENGINE_EVENTS.TRADE_UPDATED, { trade: tradeModel });
    }

    if (imported.length > 0) {
      ctx.tradingSessionService.seedActiveTrades(
        ctx.tradingSessionService.getActiveTradesRaw(),
      );
      ctx.eventEmitter.emit(ENGINE_EVENTS.WATCHLIST_NEEDS_UPDATE);
      ctx.eventEmitter.emit(ENGINE_EVENTS.RISK_GATES_UPDATED);
    }
  } finally {
    for (const p of positionsToAdopt) {
      ctx.adoptingSymbols.delete(p.symbol);
    }
  }
}

export async function adoptExchangePositionsHelper(
  ctx: SessionAdoptionContext,
  ghostPositions: any[],
  mode: string,
  config: SessionConfig | null,
  preFetchedOrders?: any[],
  bypassStartedByUsCheck = false,
  manualInitialSl?: number,
  manualCurrentSl?: number,
): Promise<TradeEntity[]> {
  const imported: TradeEntity[] = [];
  if (ghostPositions.length === 0) return imported;

  const allOrdersMap = new Map<string, any[]>();
  const useBulkAudit = ghostPositions.length > 5 && !preFetchedOrders;

  try {
    if (preFetchedOrders) {
      for (const o of preFetchedOrders) {
        const list = allOrdersMap.get(o.symbol) || [];
        list.push(o);
        allOrdersMap.set(o.symbol, list);
      }
    } else if (useBulkAudit) {
      ctx.logger.log(
        `[Reconciliation] Performing fresh bulk open order audit for ${ghostPositions.length} ghost positions...`,
      );
      const allExOrders = await ctx.orderManager.fetchAllOpenOrders();
      for (const o of allExOrders) {
        const list = allOrdersMap.get(o.symbol) || [];
        list.push(o);
        allOrdersMap.set(o.symbol, list);
      }
    }
  } catch (e) {
    ctx.logger.warn(
      `[Reconciliation] Failed to prepare orders for adoption: ${e instanceof Error ? e.message : String(e)}`,
    );
  }

  for (const exPos of ghostPositions) {
    try {
      const amt = parseFloat(exPos.positionAmt);
      const entryPrice = parseFloat(exPos.entryPrice);
      const direction = amt > 0 ? "LONG" : "SHORT";
      const qty = Math.abs(amt);
      const positionSide = exPos.positionSide || "BOTH";

      const notional = qty * entryPrice;
      if (notional < 0.1) {
        ctx.logger.debug(
          `[Reconciliation] Skipping adoption for ${exPos.symbol}: negligible notional value (${notional.toFixed(4)} USDT)`,
        );
        continue;
      }

      if (positionSide !== "BOTH") {
        ctx.logger.warn(
          `[Reconciliation] Skipping adoption for ${exPos.symbol}: Position side is ${positionSide} (Expected BOTH). Engine only supports One-Way mode.`,
        );
        continue;
      }

      let exOrders = allOrdersMap.get(exPos.symbol);
      if (!exOrders && !useBulkAudit && !preFetchedOrders) {
        ctx.logger.debug(
          `[Reconciliation] Fetching targeted orders for ghost ${exPos.symbol}`,
        );
        try {
          exOrders = await ctx.orderManager.fetchOpenOrders(exPos.symbol);
          allOrdersMap.set(exPos.symbol, exOrders);
        } catch (err) {
          ctx.logger.warn(
            `[Reconciliation] Failed to fetch orders for ${exPos.symbol} during safety check: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
      exOrders = exOrders || [];

      const startedByUs =
        bypassStartedByUsCheck ||
        (await ctx.isPositionStartedByUs(exPos.symbol, exOrders));
      if (!startedByUs) {
        ctx.logger.warn(
          `[Reconciliation] Ghost position ${exPos.symbol} was NOT started by this app instance. Skipping adoption/reconciliation to prevent multi-user interference.`,
        );
        continue;
      }

      let slPrice = 0;
      let slId: string | undefined = undefined;
      let slType: string | undefined = undefined;
      let tpPrice = 0;

      try {
        const isSl = (o: any) => {
          const type = (o.type || o.algoType || "").toUpperCase();
          return type.includes("STOP");
        };
        const isTp = (o: any) => {
          const type = (o.type || o.algoType || "").toUpperCase();
          return type.includes("TAKE_PROFIT");
        };
        const isReduce = (o: any) =>
          o.reduceOnly === true ||
          o.reduceOnly === "true" ||
          o.closePosition === true ||
          o.closePosition === "true";

        const slOrder = exOrders.find((o) => isSl(o) && isReduce(o));
        const tpOrder = exOrders.find((o) => isTp(o) && isReduce(o));

        if (slOrder) {
          slPrice = parseFloat(slOrder.stopPrice || slOrder.triggerPrice || "0");
          slId = String(slOrder.algoId || slOrder.orderId);
          slType =
            slOrder.algoId ||
            slOrder.algoType ||
            /^300000\d{10,}$/.test(slId)
              ? "algo"
              : "standard";
          ctx.logger.log(
            `[Reconciliation] Found existing SL for ${exPos.symbol}: ${slId} @ ${slPrice}`,
          );
        }
        if (tpOrder) {
          tpPrice = parseFloat(tpOrder.stopPrice || tpOrder.triggerPrice || "0");
          ctx.logger.log(
            `[Reconciliation] Found existing TP for ${exPos.symbol} @ ${tpPrice}`,
          );
        }

        if (!slOrder) {
          ctx.logger.debug(
            `[Reconciliation] No SL order found for ghost position ${exPos.symbol} in initial set. Performing exhaustive check...`,
          );

          try {
            const freshAlgoOrders = await ctx.orderManager.fetchOpenAlgoOrders(
              exPos.symbol,
              { forceFresh: true },
            );
            const freshSlOrder = freshAlgoOrders.find(
              (o) => isSl(o) && isReduce(o),
            );

            if (freshSlOrder) {
              slPrice = parseFloat(
                freshSlOrder.stopPrice || freshSlOrder.triggerPrice || "0",
              );
              slId = String(freshSlOrder.algoId || freshSlOrder.orderId);
              slType = "algo";
              ctx.logger.log(
                `[Reconciliation] Found exhaustive ghost SL for ${exPos.symbol}: ${slId} @ ${slPrice}`,
              );
            }
          } catch (freshErr) {
            ctx.logger.debug(
              `[Reconciliation] Exhaustive algo check failed for ${exPos.symbol}: ${freshErr instanceof Error ? freshErr.message : String(freshErr)}`,
            );
          }
        }

        if (!slOrder && !slId) {
          ctx.logger.debug(
            `[Reconciliation] No SL order found for ghost position ${exPos.symbol}. Total orders checked for symbol: ${exOrders.length}`,
          );
        }
      } catch (orderErr) {
        ctx.logger.warn(
          `[Reconciliation] Failed to fetch existing orders for ${exPos.symbol}: ${orderErr instanceof Error ? orderErr.message : String(orderErr)}`,
        );
      }

      const msg = `CRITICAL: Found exchange-only position for ${exPos.symbol} (${direction} ${qty} @ ${entryPrice}). ${slId ? "Discovered existing SL at " + slPrice : "No SL found"}. Importing as synthetic trade. Mode: ${mode.toUpperCase()}`;
      ctx.logger.error(msg);
      await ctx.logMessage(msg, "error");

      const slDistPct = config?.sl_distance_pct || 2.0;
      const estimatedInitialSl =
        entryPrice *
        (direction === "LONG" ? 1 - slDistPct / 100 : 1 + slDistPct / 100);

      let initialSl =
        manualInitialSl !== undefined &&
        manualInitialSl !== null &&
        manualInitialSl > 0
          ? manualInitialSl
          : estimatedInitialSl;

      if (
        !(manualInitialSl !== undefined && manualInitialSl > 0) &&
        slPrice > 0
      ) {
        const isFurther =
          direction === "LONG"
            ? slPrice < estimatedInitialSl
            : slPrice > estimatedInitialSl;
        if (isFurther) initialSl = slPrice;
      }

      const activeSl =
        manualCurrentSl !== undefined &&
        manualCurrentSl !== null &&
        manualCurrentSl > 0
          ? manualCurrentSl
          : slPrice;

      let rrSequenceIndex = -1;
      let maxRrAchieved = 0;
      const markPriceVal = parseFloat(exPos.markPrice || "0") || entryPrice;
      const unitRisk = Math.abs(entryPrice - initialSl);
      if (unitRisk > 0) {
        if (activeSl > 0) {
          const slReward =
            direction === "LONG" ? activeSl - entryPrice : entryPrice - activeSl;
          if (slReward > 0) {
            maxRrAchieved = Math.max(maxRrAchieved, slReward / unitRisk);
          }
        }
        if (markPriceVal > 0) {
          const liveReward =
            direction === "LONG"
              ? markPriceVal - entryPrice
              : entryPrice - markPriceVal;
          if (liveReward > 0) {
            maxRrAchieved = Math.max(maxRrAchieved, liveReward / unitRisk);
          }
        }
      }
      if (activeSl > 0 && config) {
        const tempTrade = {
          symbol: exPos.symbol,
          direction,
          entry_price: entryPrice,
          initial_sl: initialSl,
          current_sl: activeSl,
          mark_price: markPriceVal,
          rr_sequence_index: -1,
          max_rr_achieved: roundEight(maxRrAchieved),
        } as Trade;
        rrSequenceIndex = ctx.tradingSessionService.reconcileMilestoneFromSl(
          tempTrade,
          activeSl,
          config,
        );
        maxRrAchieved = roundEight(
          Math.max(maxRrAchieved, Number(tempTrade.max_rr_achieved || 0)),
        );
        ctx.logger.log(
          `[Reconciliation] Adopted ${exPos.symbol} reconciled milestone index: ${rrSequenceIndex}, peak RR: ${maxRrAchieved}`,
        );
      } else {
        maxRrAchieved = roundEight(maxRrAchieved);
      }

      let finalStopOrderId: string | undefined = slId;
      let finalStopOrderType: string | undefined = slType;
      let finalSlPrice =
        manualCurrentSl !== undefined &&
        manualCurrentSl !== null &&
        manualCurrentSl > 0
          ? manualCurrentSl
          : slPrice || initialSl;

      const tradeId = uuid();

      if (!slId && mode !== "paper") {
        ctx.logger.log(
          `[Reconciliation] Proactively placing Stop Loss order on exchange for adopted ${exPos.symbol} @ ${finalSlPrice}`,
        );
        try {
          const tempTrade = {
            id: tradeId,
            symbol: exPos.symbol,
            direction,
            entry_price: entryPrice,
            qty,
            initial_sl: initialSl,
            current_sl: finalSlPrice,
            binance_order_id: "RECON-" + tradeId.substring(0, 8),
            is_reconciliation: true,
          } as any;
          const slResult = await ctx.orderManager.placeStopLoss(
            tempTrade,
            finalSlPrice,
            entryPrice,
          );
          if (slResult && slResult.orderId) {
            finalStopOrderId = String(slResult.orderId);
            finalStopOrderType = "algo";
            finalSlPrice = slResult.price;
            ctx.logger.log(
              `[Reconciliation] Successfully placed proactive SL on exchange for adopted ${exPos.symbol}: ${finalStopOrderId} @ ${finalSlPrice}`,
            );
          }
        } catch (slPlaceErr) {
          ctx.logger.error(
            `[Reconciliation] Failed to place proactive SL on exchange for adopted ${exPos.symbol}: ${slPlaceErr instanceof Error ? slPlaceErr.message : String(slPlaceErr)}`,
          );
        }
      }

      const syntheticTrade = ctx.tradeRepository.create({
        id: tradeId,
        symbol: exPos.symbol,
        direction,
        entry_price: entryPrice,
        qty,
        initial_sl: initialSl,
        current_sl: finalSlPrice,
        tp: tpPrice || null,
        rr_sequence_index: rrSequenceIndex,
        max_rr_achieved: maxRrAchieved,
        status: "OPEN" as any,
        sessionId: ctx.currentSessionId,
        entry_ts: new Date(),
        is_reconciliation: true,
        strategy_label: config?.strategy_label || "Exchange Reconciliation",
        strategy_config: {
          ...config,
          trading_mode: mode,
          paper_mode: mode === "paper",
        },
        close_attempts: 0,
        close_blocked: false,
        illiquid_blocked: false,
        binance_order_id: "RECON-" + uuid().substring(0, 8),
        binance_stop_order_id: finalStopOrderId,
        binance_stop_order_type: finalStopOrderType as any,
        pnl: 0,
        risk_usdt: roundEight(Math.abs(entryPrice - initialSl) * qty),
        initial_risk_usdt: roundEight(Math.abs(entryPrice - initialSl) * qty),
        mark_price: parseFloat(exPos.markPrice || "0") || entryPrice,
        last_price: entryPrice,
        updated_at: new Date(),
      });

      await ctx.tradeRepository.save(syntheticTrade);
      imported.push(syntheticTrade);
    } catch (innerErr) {
      ctx.logger.error(
        `[Reconciliation] Failed to adopt position for ${exPos.symbol}: ${innerErr instanceof Error ? innerErr.message : String(innerErr)}`,
      );
    }
  }
  return imported;
}
