import { Injectable, Logger } from '@nestjs/common';
import { EventEmitter2, OnEvent } from '@nestjs/event-emitter';
import { Trade } from '../models/Trade';
import { SessionConfig } from '../models/SessionConfig';
import { RiskEngineService } from './riskEngine';
import { SignalEngineService } from './signalEngine';
import { OrderManagerService } from './orderManager';
import { TickerCacheService } from './ticker_cache.service';
import { KlineStoreService } from './kline_store.service';
import { SessionStateService } from './session_state.service';
import { roundEight } from '../lib/math';
import { ENGINE_EVENTS } from './events';
import { CONFIG_LIMITS, EXIT_REASONS } from '../models/constants';
import { evaluateMfeTimeStop, intervalStringToMs } from './regime-pullback.util';

const EMPTY_ARRAY: string[] = Object.freeze([]) as unknown as string[];

@Injectable()
export class PositionTrackerService {
  private readonly logger = new Logger(PositionTrackerService.name);

  private trades: Map<string, Trade> = new Map(); // symbol -> Trade
  private enteringSymbols: Set<string> = new Set(); // symbols currently in the process of entering
  private inFlightEntries: Map<string, Trade> = new Map(); // symbols with dispatched orders but not yet in trades Map
  private pendingRisk: Map<string, number> = new Map(); // symbol -> reserved risk amount
  private closingSymbols: Set<string> = new Set(); // symbols currently in the process of closing
  private rrSequenceIndex: Map<string, number> = new Map(); // symbol -> current milestone index
  public peakRrSwitchHits: Map<string, number> = new Map(); // strategy_label -> hits
  public tradePeakRrSwitchHandled: Set<string> = new Set(); // trade.id -> whether this trade has contributed to the switch count
  private dirtyTrailingSymbols: Map<string, { config: SessionConfig; lastReason: string }> = new Map();
  private ratchetBackoffMap: Map<string, { until: number; count: number; lastErrorCode: string; lastLoggedTs: number; lastTargetSl: number }> = new Map();
  private lastEmittedMaxRr: Map<string, number> = new Map();
  private _totalRisk: number = 0;
  private _pendingRiskTotal: number = 0; // BOLT: Track total pending risk in O(1)
  private _activeListCache: Trade[] | null = null;
  private readonly watchedTickerSymbols: Set<string> = new Set();
  private readonly activeConfigCache: Map<string, { baseRef: any; stratRef: any; merged: SessionConfig }> = new Map();

  constructor(
    private readonly riskEngine: RiskEngineService,
    private readonly signalEngine: SignalEngineService,
    private readonly orderManager: OrderManagerService,
    private readonly tickerCache: TickerCacheService,
    private readonly klineStore: KlineStoreService,
    private readonly sessionState: SessionStateService,
    private readonly eventEmitter: EventEmitter2,
  ) {
    if (typeof (this.tickerCache as any)?.enablePriceWatchFilter === 'function') {
      (this.tickerCache as any).enablePriceWatchFilter();
    }
  }

  private watchTickerSymbol(symbol: string): void {
    if (!symbol || this.watchedTickerSymbols.has(symbol)) return;
    this.watchedTickerSymbols.add(symbol);
    if (typeof (this.tickerCache as any)?.watchPriceSymbol === 'function') {
      (this.tickerCache as any).watchPriceSymbol(symbol);
    }
  }

  private unwatchTickerSymbol(symbol: string): void {
    if (!symbol || !this.watchedTickerSymbols.has(symbol)) return;
    this.watchedTickerSymbols.delete(symbol);
    if (typeof (this.tickerCache as any)?.unwatchPriceSymbol === 'function') {
      (this.tickerCache as any).unwatchPriceSymbol(symbol);
    }
  }

  private unwatchAllTickerSymbols(): void {
    if (this.watchedTickerSymbols.size === 0) return;
    const unwatch = (this.tickerCache as any)?.unwatchPriceSymbol;
    if (typeof unwatch === 'function') {
      for (const sym of this.watchedTickerSymbols) {
        unwatch.call(this.tickerCache, sym);
      }
    }
    this.watchedTickerSymbols.clear();
  }

  hasSymbol(symbol: string): boolean {
    return this.trades.has(symbol) || this.enteringSymbols.has(symbol);
  }

  isEntering(symbol: string): boolean {
    return this.enteringSymbols.has(symbol);
  }

  isClosing(symbol: string): boolean {
    return this.closingSymbols.has(symbol);
  }

  /**
   * BOLT: Full reset of internal tracking state to prevent leaks between sessions.
   */
  clear(): void {
    this.unwatchAllTickerSymbols();
    this.activeConfigCache.clear();
    this.trades.clear();
    this.enteringSymbols.clear();
    this.inFlightEntries.clear();
    this.pendingRisk.clear();
    this.closingSymbols.clear();
    this.rrSequenceIndex.clear();
    this.peakRrSwitchHits.clear();
    this.tradePeakRrSwitchHandled.clear();
    this.dirtyTrailingSymbols.clear();
    this.ratchetBackoffMap.clear();
    this.lastEmittedMaxRr.clear();
    this._totalRisk = 0;
    this._pendingRiskTotal = 0;
    this.sessionState.setActiveTrades([]);
    this._activeListCache = null;
    this.logger.log('[PositionTracker] Internal state cleared.');
  }

  private emitTradeUpdated(trade: Trade): void {
    const tradeKey = trade.id || trade.symbol;
    if (tradeKey) {
      this.lastEmittedMaxRr.set(tradeKey, Number(trade.max_rr_achieved || 0));
    }
    this.eventEmitter.emit(ENGINE_EVENTS.TRADE_UPDATED, { trade });
  }

  /**
   * Central Peak/Min R:R tracker: updates max_rr_achieved & min_rr_achieved on every price observation,
   * hydrates Dynamic RR Milestone Switch hits, and emits TRADE_UPDATED whenever cumulative gain since
   * the last persisted/emitted Peak R:R reaches >= 0.1R (including sequences of < 0.1R sub-ticks).
   */
  public updateTradeRrExtremes(trade: Trade, currentPrice: number, config?: SessionConfig): void {
    if (!trade || trade.status !== 'OPEN' || !Number.isFinite(currentPrice) || currentPrice <= 0) return;
    const entryPrice = Number(trade.entry_price);
    const initialSl = Number(trade.initial_sl);
    const risk = Math.abs(entryPrice - initialSl);
    if (!Number.isFinite(risk) || risk <= 0) return;

    const reward = trade.direction === 'LONG' ? currentPrice - entryPrice : entryPrice - currentPrice;
    const liveRr = reward / risk;
    if (!Number.isFinite(liveRr)) return;

    const entryMs = trade.entry_ts ? new Date(trade.entry_ts).getTime() : 0;
    const elapsedMs = entryMs > 0 && Number.isFinite(entryMs)
      ? Math.min(365 * 86400_000, Math.max(0, Date.now() - entryMs))
      : null;

    const tradeKey = trade.id || trade.symbol;
    const oldMaxRr = Number(trade.max_rr_achieved || 0);
    if (liveRr > oldMaxRr) {
      const nextMaxRr = roundEight(liveRr);
      trade.max_rr_achieved = nextMaxRr;
      if (elapsedMs !== null) {
        trade.time_to_mfe_ms = elapsedMs;
      }
      const lastEmitted = this.lastEmittedMaxRr.get(tradeKey) ?? oldMaxRr;
      if (nextMaxRr - lastEmitted >= 0.1) {
        this.emitTradeUpdated(trade);
      }
    }

    if (
      trade.min_rr_achieved === undefined ||
      trade.min_rr_achieved === null ||
      trade.min_rr_achieved === 0 ||
      liveRr < trade.min_rr_achieved
    ) {
      trade.min_rr_achieved = roundEight(liveRr);
      if (elapsedMs !== null) {
        trade.time_to_mae_ms = elapsedMs;
      }
    }

    this.hydratePeakRrSwitchState(trade, config);
  }

  private isRatchetInBackoff(symbol: string): boolean {
    const entry = this.ratchetBackoffMap.get(symbol);
    if (!entry) return false;
    if (Date.now() < entry.until) return true;
    return false;
  }

  private recordRatchetFailureBackoff(
    trade: Trade,
    prevSl: number,
    attemptedSl: number,
    updateRes: { errorCode?: number | string; error?: string },
    contextType: 'SL_RATCHET_FAILED' | 'SL_TRAILING_FAILED' | 'SL_LOCK_FAILED',
    logPrefix: string,
    extraDetails?: Record<string, any>,
  ): void {
    const symbol = trade.symbol;
    const now = Date.now();
    const prevEntry = this.ratchetBackoffMap.get(symbol);
    const errCode = String(updateRes.errorCode || 'ERR');
    const count = (prevEntry && prevEntry.lastErrorCode === errCode) ? prevEntry.count + 1 : 1;

    // Exponential backoff: 15s -> 30s -> 60s -> 120s cap (or banUntil if banned/rate-limited)
    let backoffMs = Math.min(120000, 15000 * Math.pow(2, Math.min(count - 1, 3)));
    if (errCode === 'IP_BANNED' || errCode === 'WEIGHT_LIMIT_EXCEEDED' || errCode === 'ORDER_SLOTS_EXCEEDED') {
      const banUntil = this.sessionState?.apiStatus?.banUntil || 0;
      if (banUntil > now) {
        backoffMs = Math.max(backoffMs, banUntil - now);
      } else {
        backoffMs = Math.max(backoffMs, 30000);
      }
    }

    const lastLoggedTs = prevEntry?.lastLoggedTs || 0;
    const isSameFailure = prevEntry && prevEntry.lastErrorCode === errCode && Math.abs(prevEntry.lastTargetSl - attemptedSl) < 0.00000001;
    const shouldEmitLogAndPersist = !isSameFailure || (now - lastLoggedTs >= 120000);

    this.ratchetBackoffMap.set(symbol, {
      until: now + backoffMs,
      count,
      lastErrorCode: errCode,
      lastLoggedTs: shouldEmitLogAndPersist ? now : lastLoggedTs,
      lastTargetSl: attemptedSl,
    });

    if (shouldEmitLogAndPersist) {
      const errCodeStr = updateRes.errorCode ? ` [Code: ${updateRes.errorCode}]` : '';
      const errDetail = updateRes.error ? `: ${updateRes.error}` : '';
      const logMsg = `${logPrefix}${errCodeStr}${errDetail}. Local SL remains ${Number(trade.current_sl)}. (Retry backoff: ${Math.ceil(backoffMs / 1000)}s)`;
      this.logger.warn(logMsg);
      this.eventEmitter.emit(ENGINE_EVENTS.LOG_MESSAGE, { msg: logMsg, level: 'warn' });
      this.recordActiveTradeEvent(
        trade,
        contextType,
        `SL move ${prevSl} → ${attemptedSl} failed on Binance${errCodeStr}${errDetail}. Local SL remains ${Number(trade.current_sl)}.`,
        'warn',
        { prevSl, attemptedSl, errorCode: updateRes.errorCode, error: updateRes.error, backoffSec: Math.ceil(backoffMs / 1000), ...extraDetails },
      );
    }
  }

  markDirty(symbol: string, config: SessionConfig, reason: string): void {
    if (!config) return;
    this.dirtyTrailingSymbols.set(symbol, { config, lastReason: reason });
    this.logger.debug(`[SL Ratchet] Marked ${symbol} dirty for retry (Reason: ${reason}).`);
  }

  recordRatchetDeferral(trade: Trade, reason: string): void {
    if (!trade) return;
    const reasonText = `DEFERRED_${reason}`;
    const adjustments = trade.sl_adjustments || [];
    const lastAdj = adjustments.length > 0 ? adjustments[adjustments.length - 1] : null;

    // Deduplicate consecutive identical deferral records to prevent sl_adjustments array bloat
    if (lastAdj && lastAdj.reason === reasonText) {
      return;
    }

    this.logSlAdjustment(trade, Number(trade.current_sl) || 0, Number(trade.current_sl) || 0, -6, false, reasonText);
  }

  async onRatchetComplete(symbol: string): Promise<void> {
    const dirtyInfo = this.dirtyTrailingSymbols.get(symbol);
    if (!dirtyInfo) return;

    // Do not immediately self-retrigger if symbol is in failure/ban backoff or session is banned
    if (this.isRatchetInBackoff(symbol) || (!dirtyInfo.config?.paper_mode && (this.sessionState?.isBanned?.() || this.sessionState?.isGeoBlocked?.()))) {
      this.dirtyTrailingSymbols.delete(symbol);
      return;
    }

    const currentPrice = (this.tickerCache?.getPrice ? this.tickerCache.getPrice(symbol) : null) || 0;
    if (!currentPrice || currentPrice <= 0) return;

    this.logger.log(`[SL Ratchet Retry] Ratchet lock released for ${symbol}. Retrying deferred trailing check (Prev reason: ${dirtyInfo.lastReason}) @ ${currentPrice}...`);
    this.dirtyTrailingSymbols.delete(symbol);

    await this.onTickerUpdate(symbol, currentPrice, dirtyInfo.config);
  }

  @OnEvent(ENGINE_EVENTS.TICKER_PRICE_UPDATED)
  async handleTickerPriceUpdated(payload: { symbol: string; price: number }): Promise<void> {
    if (!payload || !payload.symbol || !payload.price) return;
    if (this.trades.has(payload.symbol)) {
      await this.onTickerUpdate(payload.symbol, payload.price);
    }
  }

  async onTickerUpdate(symbol: string, currentPrice: number, config?: SessionConfig): Promise<void> {
    const trade = this.trades.get(symbol);
    if (!trade || trade.status !== 'OPEN') {
      this.dirtyTrailingSymbols.delete(symbol);
      return;
    }

    const baseSessionConfig = this.sessionState?.config || {};
    let activeConfig: SessionConfig;
    if (config) {
      activeConfig = { ...baseSessionConfig, ...config, ...(trade.strategy_config || {}) } as SessionConfig;
    } else {
      const stratRef = trade.strategy_config;
      const cached = this.activeConfigCache.get(symbol);
      if (cached && cached.baseRef === baseSessionConfig && cached.stratRef === stratRef) {
        activeConfig = cached.merged;
      } else {
        activeConfig = (stratRef ? { ...baseSessionConfig, ...stratRef } : baseSessionConfig) as SessionConfig;
        this.activeConfigCache.set(symbol, { baseRef: baseSessionConfig, stratRef, merged: activeConfig });
      }
    }
    if (!activeConfig) return;

    // SRE: Suppress live SL ratcheting during active IP ban / rate-limit cooldown or per-symbol failure backoff
    const isPaper = activeConfig.paper_mode ?? (this.sessionState?.config?.paper_mode ?? false);
    if (!isPaper && (this.sessionState?.isBanned?.() || this.sessionState?.isGeoBlocked?.())) {
      return;
    }

    const slAdjusted: boolean = await this.checkRrSequenceAdjustments(symbol, currentPrice, activeConfig);
    if (!slAdjusted) {
      await this.checkTrailingStop(symbol, currentPrice, activeConfig);
      if (trade.is_knife) {
        await this.checkKnifeTrailingStop(symbol, currentPrice, activeConfig);
      }
    }
  }

  activeList(): Trade[] {
    if (this._activeListCache) return this._activeListCache;
    this._activeListCache = Array.from(this.trades.values());
    return this._activeListCache;
  }

  activeCount(): number {
    return this.trades.size;
  }

  enteringCount(): number {
    return this.enteringSymbols.size;
  }

  getInFlightSymbols(): string[] {
    return Array.from(this.inFlightEntries.keys());
  }

  /**
   * BOLT OPTIMIZATION: Returns unique symbols for open trades, entering symbols, and in-flight entries.
   * Short-circuits empty tracking collections with frozen EMPTY_ARRAY constant to avoid heap allocations.
   */
  getPositionSymbols(): string[] {
    if (this.trades.size === 0 && this.enteringSymbols.size === 0 && this.inFlightEntries.size === 0) {
      return EMPTY_ARRAY;
    }
    const set = new Set<string>();
    for (const t of this.trades.values()) {
      if (t.symbol) set.add(t.symbol);
    }
    for (const s of this.enteringSymbols) set.add(s);
    for (const s of this.inFlightEntries.keys()) set.add(s);
    return Array.from(set);
  }

  getInFlightEntry(symbol: string): Trade | undefined {
    return this.inFlightEntries.get(symbol);
  }

  setInFlight(symbol: string, trade: Trade): void {
    this.inFlightEntries.set(symbol, trade);
  }

  clearInFlight(symbol: string): void {
    this.inFlightEntries.delete(symbol);
  }

  /**
   * BOLT OPTIMIZATION: Returns pre-calculated total risk in O(1),
   * including pending risk reserved for trades currently entering.
   */
  totalRisk(): number {
    return roundEight(this._totalRisk + this._pendingRiskTotal);
  }

  setEntering(symbol: string, entering: boolean, reservedRisk: number = 0): void {
    if (entering) {
      this.enteringSymbols.add(symbol);
      if (reservedRisk > 0) {
        // If updating or re-setting, remove old reserved amount first to maintain O(1) sum
        const oldReserved = this.pendingRisk.get(symbol) || 0;
        const newTotal = this._pendingRiskTotal - oldReserved + reservedRisk;
        this._pendingRiskTotal = roundEight(Number.isFinite(newTotal) ? newTotal : 0);

        this.pendingRisk.set(symbol, reservedRisk);
        this.logger.debug(`[Risk Integrity] Reserved ${reservedRisk} USDT risk for ${symbol} entry. Total Pending: ${this._pendingRiskTotal}`);
      }
    } else {
      this.enteringSymbols.delete(symbol);
      const oldReserved = this.pendingRisk.get(symbol) || 0;
      if (oldReserved > 0) {
        const newTotal = this._pendingRiskTotal - oldReserved;
        this._pendingRiskTotal = roundEight(Number.isFinite(newTotal) ? newTotal : 0);
        this.pendingRisk.delete(symbol);
        this.logger.debug(`[Risk Integrity] Released ${oldReserved} USDT risk for ${symbol}. Total Pending: ${this._pendingRiskTotal}`);
      }
    }

    // SRE: Defensive catch-all to prevent drift from Map state
    if (!entering && this.enteringSymbols.size === 0 && this._pendingRiskTotal !== 0) {
       this.recalculateTotalRisk();
    }
  }

  private resolveTradeStrategyConfig(trade: Trade, config?: SessionConfig): SessionConfig | undefined {
    const baseConfig = config || (this.sessionState as any)?.config;
    const tradeCfg = trade?.strategy_config;
    if (!baseConfig && !tradeCfg) return undefined;
    const stratLabel = trade?.strategy_label || tradeCfg?.strategy_label || baseConfig?.strategy_label || 'Momentum Strategy';
    const matchedVariant = Array.isArray(baseConfig?.strategy_variants)
      ? baseConfig.strategy_variants.find((v: any) => v && v.strategy_label === stratLabel)
      : undefined;
    return {
      ...(baseConfig || {}),
      ...(matchedVariant || {}),
      ...(tradeCfg || {}),
      strategy_label: stratLabel,
    } as SessionConfig;
  }

  public hydratePeakRrSwitchState(trade: Trade, config?: SessionConfig): void {
    if (!trade || (trade.status && trade.status !== 'OPEN')) return;
    const activeConfig = this.resolveTradeStrategyConfig(trade, config);
    if (!activeConfig) return;

    if (
      activeConfig.tp_mode === 'exp_rr_seq_switch' &&
      activeConfig.peak_rr_switch_threshold &&
      activeConfig.peak_rr_switch_threshold > 0
    ) {
      const tradeKey = trade.id || trade.symbol;
      const maxRr = Number(trade.max_rr_achieved || 0);
      if (tradeKey && maxRr >= activeConfig.peak_rr_switch_threshold && !this.tradePeakRrSwitchHandled.has(tradeKey)) {
        const stratLabel = trade.strategy_label || activeConfig.strategy_label || 'Momentum Strategy';
        const currentHits = this.peakRrSwitchHits.get(stratLabel) || 0;
        this.peakRrSwitchHits.set(stratLabel, currentHits + 1);
        this.tradePeakRrSwitchHandled.add(tradeKey);
        this.logger.log(
          `[Milestone Switch] Hydrated peak RR switch hit for ${trade.symbol} (${maxRr}R >= ${activeConfig.peak_rr_switch_threshold}R). Strategy ${stratLabel} switch hit count: ${currentHits + 1}`,
        );
      }
    }
  }

  /**
   * SRE/DATA: Hydrate and sanitize max_rr_achieved from DB state, milestone index, SL lock, or live price,
   * and restore in-memory peakRrSwitchHits / tradePeakRrSwitchHandled across restarts and session resumptions.
   */
  public hydrateMaxRr(trade: Trade, config?: SessionConfig): void {
    const rawVal = Number(trade.max_rr_achieved);
    let maxRr = !isNaN(rawVal) && isFinite(rawVal) ? rawVal : 0;

    const activeConfig = this.resolveTradeStrategyConfig(trade, config);
    const stratLabel = trade.strategy_label || activeConfig?.strategy_label || 'Momentum Strategy';
    let liveRrSeq = (trade.live_rr_sequence && trade.live_rr_sequence.length > 0)
      ? trade.live_rr_sequence
      : (activeConfig?.live_rr_sequence || []);

    if (
      (!trade.live_rr_sequence || trade.live_rr_sequence.length === 0) &&
      activeConfig?.tp_mode === 'exp_rr_seq_switch' &&
      activeConfig.peak_rr_switch_threshold &&
      activeConfig.switched_live_rr_sequence?.length
    ) {
      const existingHits = this.peakRrSwitchHits.get(stratLabel) || 0;
      const wouldQualifyForSwitch = maxRr >= activeConfig.peak_rr_switch_threshold;
      if (existingHits + (wouldQualifyForSwitch ? 1 : 0) >= (activeConfig.peak_rr_switch_count || 1)) {
        liveRrSeq = activeConfig.switched_live_rr_sequence;
      }
    }

    // 1. Floor from milestone index if valid
    const seqIndex = trade.rr_sequence_index ?? -1;
    if (seqIndex >= 0 && liveRrSeq[seqIndex] !== undefined) {
      maxRr = Math.max(maxRr, Number(liveRrSeq[seqIndex]) || 0);
    }

    const risk = Math.abs(Number(trade.entry_price) - Number(trade.initial_sl));
    if (risk > 0) {
      // 2. Floor from current SL locked profit
      if (Number(trade.current_sl) && Number(trade.current_sl) > 0) {
        const slReward = trade.direction === 'LONG'
          ? Number(trade.current_sl) - Number(trade.entry_price)
          : Number(trade.entry_price) - Number(trade.current_sl);
        if (slReward > 0) {
          maxRr = Math.max(maxRr, slReward / risk);
        }
      }

      // 3. Floor from current price / mark price / last price
      const currentPrice = (this.tickerCache?.getPrice ? this.tickerCache.getPrice(trade.symbol) : undefined) || Number(trade.mark_price) || trade.last_price;
      if (currentPrice && currentPrice > 0) {
        const liveReward = trade.direction === 'LONG'
          ? currentPrice - Number(trade.entry_price)
          : Number(trade.entry_price) - currentPrice;
        if (liveReward > 0) {
          maxRr = Math.max(maxRr, liveReward / risk);
        }
      }

      // 3b. Floor from strictly post-entry cached klines if already available in memory
      const entryTsRaw: any = (trade as any).entry_ts;
      const entryTsMs = entryTsRaw instanceof Date
        ? entryTsRaw.getTime()
        : (typeof entryTsRaw === 'number'
            ? (entryTsRaw < 1e11 ? entryTsRaw * 1000 : entryTsRaw)
            : (typeof entryTsRaw === 'string' ? Date.parse(entryTsRaw) : 0));
      if (entryTsMs > 0 && Number.isFinite(entryTsMs) && typeof (this.klineStore as any)?.getRawCandles === 'function') {
        try {
          const candidateTfs = Array.from(
            new Set(
              [activeConfig?.scan_interval, '1m', (activeConfig as any)?.kline_interval].filter(
                (tf): tf is string => typeof tf === 'string' && tf.trim().length > 0,
              ),
            ),
          );
          for (const tf of candidateTfs) {
            const candles = (this.klineStore as any).getRawCandles(trade.symbol, tf);
            if (!Array.isArray(candles) || candles.length === 0) continue;
            for (let cIdx = 0; cIdx < candles.length; cIdx++) {
              const c = candles[cIdx];
              if (!c) continue;
              const cTimeRaw = Number(c.time);
              const cTimeMs = cTimeRaw > 0 && cTimeRaw < 1e11 ? cTimeRaw * 1000 : cTimeRaw;
              if (!Number.isFinite(cTimeMs) || cTimeMs < entryTsMs) continue;
              const extremePx = trade.direction === 'LONG' ? Number(c.high) : Number(c.low);
              if (!Number.isFinite(extremePx) || extremePx <= 0) continue;
              const candleReward = trade.direction === 'LONG'
                ? extremePx - Number(trade.entry_price)
                : Number(trade.entry_price) - extremePx;
              if (candleReward > 0) {
                maxRr = Math.max(maxRr, candleReward / risk);
              }
            }
          }
        } catch {
          // Ignore optional kline cache lookup failures
        }
      }
    }

    trade.max_rr_achieved = roundEight(maxRr);

    // 4. Restore Dynamic RR Switch state if trade has reached or exceeded switch threshold
    this.hydratePeakRrSwitchState(trade, activeConfig);

    // 5. Re-floor against switched_live_rr_sequence if switch is now active
    if (
      (!trade.live_rr_sequence || trade.live_rr_sequence.length === 0) &&
      activeConfig?.tp_mode === 'exp_rr_seq_switch' &&
      activeConfig.switched_live_rr_sequence?.length &&
      seqIndex >= 0 &&
      (this.peakRrSwitchHits.get(stratLabel) || 0) >= (activeConfig.peak_rr_switch_count || 1)
    ) {
      const switchedMilestoneRr = Number(activeConfig.switched_live_rr_sequence[seqIndex]) || 0;
      if (switchedMilestoneRr > trade.max_rr_achieved) {
        trade.max_rr_achieved = roundEight(switchedMilestoneRr);
      }
    }
  }

  addTrade(trade: Trade): void {
    // CHRONOS: Skip adding trades that were already closed while in-flight
    if (trade.status !== 'OPEN') {
      this.logger.debug(`[PositionTracker] Skipping addTrade for ${trade.symbol} - already in terminal status ${trade.status}`);
      this.clearInFlight(trade.symbol);
      this.setEntering(trade.symbol, false);
      return;
    }

    // Correctly handle symbol overwrites to prevent double-counting risk
    const existing = this.trades.get(trade.symbol);
    if (existing) {
      this._totalRisk = roundEight(this._totalRisk - (existing.risk_usdt || 0));
    }

    // Hydrate max_rr_achieved to ensure numbers are coerced and floored against milestones/profit
    this.hydrateMaxRr(trade);
    this.lastEmittedMaxRr.set(trade.id || trade.symbol, Number(trade.max_rr_achieved || 0));

    // SRE: Ensure risk is correctly calculated before adding to total
    this.refreshTradeRisk(trade, true);

    this.trades.set(trade.symbol, trade);
    this.watchTickerSymbol(trade.symbol);
    this.activeConfigCache.delete(trade.symbol);
    // DATA-07: Initialize milestone tracker from trade state for persistent state recovery
    this.rrSequenceIndex.set(trade.symbol, trade.rr_sequence_index ?? -1);
    this._totalRisk = roundEight(this._totalRisk + (trade.risk_usdt || 0));

    // SRE: If we just added a trade, ensure we released the entering risk for this symbol
    if (this.enteringSymbols.has(trade.symbol)) {
       this.setEntering(trade.symbol, false);
    }

    // SRE: Remove from in-flight registry now that it's in active trades
    this.clearInFlight(trade.symbol);

    // BOLT: Proactively synchronize SessionState to prevent race conditions in UDS handlers
    this.sessionState.setActiveTrades(Array.from(this.trades.values()));

    this._activeListCache = null;

    // DIAGNOSTIC LOGGING: Emit trailing stop persistence diagnostic log
    // Only log if it's a new trade (not an overwrite) to prevent double-logging during promotion.
    if (!existing) {
      const slAdjCount = trade.sl_adjustments ? trade.sl_adjustments.length : 0;
      const diagMsg = `[Trailing Stop State] Active trade ${trade.symbol} initialized: Entry=${Number(trade.entry_price)}, Current SL=${Number(trade.current_sl) || Number(trade.initial_sl)}, Peak R:R=${trade.max_rr_achieved || 0}R, Milestone Index=${trade.rr_sequence_index ?? -1}, Adjustments=${slAdjCount}`;
      this.logger.log(diagMsg);
      this.eventEmitter.emit(ENGINE_EVENTS.LOG_MESSAGE, {
        msg: diagMsg,
        level: 'info',
      });
    }

    this.eventEmitter.emit(ENGINE_EVENTS.WATCHLIST_NEEDS_UPDATE);
  }

  isExitSignalOverrideActive(trade: Trade, config: SessionConfig): boolean {
    if (!config || !config.exit_signals_override_ratchet) return false;

    // Refresh exit signals to get the latest targets
    const exitInterval = config.scan_interval || '1m';
    this.orderManager.checkExitSignals(trade.symbol, trade, config, exitInterval);

    const currentPrice = this.tickerCache.getPrice(trade.symbol) || Number(trade.mark_price) || trade.last_price || Number(trade.entry_price);
    if (!currentPrice || !Number(trade.entry_price) || !trade.qty) return false;

    let currentPnl = 0;
    if (trade.direction === 'LONG') {
      currentPnl = (currentPrice - Number(trade.entry_price)) * trade.qty;
    } else {
      currentPnl = (Number(trade.entry_price) - currentPrice) * trade.qty;
    }

    if (currentPnl <= 0) return false;

    // Check trade.exit_signals_status which was populated by checkExitSignals above
    if (!trade.exit_signals_status) return false;

    // BOLT OPTIMIZATION: Use for...in loop instead of Object.entries to eliminate key-value entry array and tuple allocations
    for (const key in trade.exit_signals_status) {
      if (!Object.prototype.hasOwnProperty.call(trade.exit_signals_status, key)) continue;
      const sigStatus = (trade.exit_signals_status as Record<string, any>)[key];
      if (sigStatus && sigStatus.threshold_is_price && typeof sigStatus.threshold === 'number' && sigStatus.threshold > 0) {
        let signalPnl = 0;
        if (trade.direction === 'LONG') {
          signalPnl = (sigStatus.threshold - Number(trade.entry_price)) * trade.qty;
        } else {
          signalPnl = (Number(trade.entry_price) - sigStatus.threshold) * trade.qty;
        }

        if (signalPnl > 0 && currentPnl > signalPnl) {
          return true;
        }
      }
    }

    return false;
  }

  async handleExitSignalOverrideIfNeeded(trade: Trade, config: SessionConfig): Promise<boolean> {
    if (this.isExitSignalOverrideActive(trade, config)) {
      if (Number(trade.current_sl) && Number(trade.current_sl) > 0) {
        this.logger.log(`[SL Override] Active profit exceeds positive exit target for ${trade.symbol}. Removing SL on runtime.`);
        if (trade.binance_stop_order_id && !config.paper_mode) {
          try {
            await this.orderManager.cancelBinanceOrder(trade.symbol, trade.binance_stop_order_id, trade.binance_stop_order_type || 'standard');
          } catch (err) {
            this.logger.warn(`[SL Override] Failed to cancel exchange SL for ${trade.symbol}: ${err instanceof Error ? err.message : String(err)}`);
          }
          trade.binance_stop_order_id = undefined;
          trade.binance_stop_order_type = undefined;
        }
        this.logSlAdjustment(trade, Number(trade.current_sl), 0, -5, false);
        trade.current_sl = 0;
        trade.updated_at = new Date();
        this.refreshTradeRisk(trade, false, undefined, config);
      }
      return true;
    }
    return false;
  }

  async checkRrSequenceAdjustments(
    symbol: string,
    currentPrice: number,
    config: SessionConfig,
  ): Promise<boolean> {
    const trade = this.trades.get(symbol);
    if (!trade || trade.status !== 'OPEN') return false;

    // Always capture Peak/Min R:R even if exit signal override returns early below
    this.updateTradeRrExtremes(trade, currentPrice, config);

    if (await this.handleExitSignalOverrideIfNeeded(trade, config)) {
      return false;
    }

    // Calculate current R:R metrics
    const risk = Math.abs(Number(trade.entry_price) - Number(trade.initial_sl));
    if (risk <= 0) return false;

    // Find highest milestone crossed by max_rr
    let currentIndex = -1;
    let liveRrSequence = (trade.live_rr_sequence && trade.live_rr_sequence.length > 0) ? trade.live_rr_sequence : (config.live_rr_sequence || []);
    let exitRrSequence = (trade.exit_rr_sequence && trade.exit_rr_sequence.length > 0) ? trade.exit_rr_sequence : (config.exit_rr_sequence || []);

    // Apply Switch logic if mode is enabled and condition met
    if (config.tp_mode === 'exp_rr_seq_switch' && config.peak_rr_switch_threshold) {
      const stratLabel = trade.strategy_label || 'Momentum Strategy';
      const hits = this.peakRrSwitchHits.get(stratLabel) || 0;
      if (hits >= (config.peak_rr_switch_count || 1)) {
        liveRrSequence = config.switched_live_rr_sequence || liveRrSequence;
        exitRrSequence = config.switched_exit_rr_sequence || exitRrSequence;
      }
    }

    for (let i = 0; i < liveRrSequence.length; i++) {
      if (trade.max_rr_achieved >= liveRrSequence[i]) {
        currentIndex = i;
      }
    }

    const prevIndex = this.rrSequenceIndex.get(symbol) ?? -1;

    if (currentIndex >= 0) {
      // Get target RR for this milestone (fallback to last valid element if sequence length mismatched)
      const exitRr = exitRrSequence[currentIndex] !== undefined
        ? exitRrSequence[currentIndex]
        : (exitRrSequence.length > 0 ? exitRrSequence[exitRrSequence.length - 1] : 0);

      // Calculate new SL based on target RR
      let targetSl: number;
      // BOLT/FEE: Breakeven must account for round-trip taker fees (approx 0.04% * 2 = 0.08%).
      // We apply a minimal offset so a 0 RR milestone actually covers the fee drag.
      const FEE_OFFSET_PCT = 0.001; // 0.1% fee offset buffer
      const feeOffset = Number(trade.entry_price) * FEE_OFFSET_PCT;

      if (trade.direction === 'LONG') {
        // For LONG: breakeven is entry + fee offset; positive exit RR locks profit above entry.
        targetSl = Number(trade.entry_price) + feeOffset + risk * exitRr;
      } else {
        // For SHORT: breakeven is entry - fee offset; positive exit RR locks profit below entry.
        targetSl = Number(trade.entry_price) - feeOffset - risk * exitRr;
      }

      // SRE/DEBUG: Catch-up evaluation. Check if current SL is lagging behind targetSl for the achieved milestone.
      const minDelta = Number(trade.entry_price) * 0.0001;
      let isSlBehindTarget: boolean = false;
      if (trade.direction === 'LONG') {
        isSlBehindTarget = !Number(trade.current_sl) || Number(trade.current_sl) < targetSl - Math.max(0.00000001, minDelta);
      } else {
        isSlBehindTarget = !Number(trade.current_sl) || Number(trade.current_sl) > targetSl + Math.max(0.00000001, minDelta);
      }

      // If we crossed a new milestone OR current SL lags behind target SL for the achieved milestone, update SL
      if (currentIndex > prevIndex || isSlBehindTarget) {
        // SRE: Ratchet Race Guard. If an exchange-side mutation is already in flight for this symbol,
        // skip evaluation to prevent redundant overlapping requests.
        if (this.orderManager.isRatcheting(symbol)) {
           this.markDirty(symbol, config, 'MUTEX_LOCKED');
           this.recordRatchetDeferral(trade, 'MUTEX_LOCKED');
           this.logger.debug(`[SL Ratchet] Mutex lock active for ${symbol}, deferring ratchet evaluation and recording skip audit.`);
           return false;
        }

        if (isNaN(targetSl) || !isFinite(targetSl) || targetSl <= 0) {
          this.logger.debug(`[RrSequence] Derived target SL ${targetSl} for ${symbol} is invalid or non-positive. Skipping adjustment.`);
          return false;
        }

        // DATA-07: Ensure the target SL is filtered/rounded to exchange tick size BEFORE comparison.
        // This prevents infinite cancel-replace loops caused by precision mismatches between
        // internal float math (e.g. 0.1886835) and exchange tick sizes (e.g. 0.1887).
        const filtered = this.orderManager.applyFilters(symbol, targetSl, trade.qty, {
          priceRounding: trade.direction === 'LONG' ? 'floor' : 'ceil',
          skipNotionalCheck: true
        });
        let newSl: number = filtered.price;

        // Audit Item: Dynamic Trailing Boundary Guard
        // Prevents "Order would immediately trigger" rejections and instant fills by ensuring
        // the new SL is not too close to (or beyond) the current market price.
        const bufferPct = config.trailing_guard_buffer_pct ?? CONFIG_LIMITS.TRAILING_GUARD_DEFAULT;
        const buffer = currentPrice * (bufferPct / 100);
        if (trade.direction === 'LONG') {
          if (newSl >= currentPrice - buffer) {
            const cappedSl = currentPrice - buffer;
            const msg = `[Trailing Guard] Long SL ${Number(newSl || 0).toFixed(5)} capped at ${Number(cappedSl).toFixed(5)} (Market: ${Number(currentPrice || 0).toFixed(5)})`;
            this.logger.warn(msg);
            this.eventEmitter.emit(ENGINE_EVENTS.LOG_MESSAGE, { msg, level: 'warn' });
            newSl = cappedSl;
          }
          // SAFETY: Never let trailing guard buffer push newSl below existing Number(trade.current_sl)!
          if (Number(trade.current_sl) && Number(trade.current_sl) > 0 && newSl < Number(trade.current_sl)) {
            newSl = Number(trade.current_sl);
          }
        } else {
          if (newSl <= currentPrice + buffer) {
            const cappedSl = currentPrice + buffer;
            const msg = `[Trailing Guard] Short SL ${Number(newSl || 0).toFixed(5)} capped at ${Number(cappedSl).toFixed(5)} (Market: ${Number(currentPrice || 0).toFixed(5)})`;
            this.logger.warn(msg);
            this.eventEmitter.emit(ENGINE_EVENTS.LOG_MESSAGE, { msg, level: 'warn' });
            newSl = cappedSl;
          }
          // SAFETY: Never let trailing guard buffer push newSl above existing Number(trade.current_sl) for short!
          if (Number(trade.current_sl) && Number(trade.current_sl) > 0 && newSl > Number(trade.current_sl)) {
            newSl = Number(trade.current_sl);
          }
        }

        // Only move SL deeper into profit (stricter protection)
        // For discrete milestone ratchets / catch-ups, compare against current_sl using micro-epsilon
        // so tiny float differences or minDelta don't block reaching target breakeven/milestone SL.
        let shouldUpdate: boolean = false;
        if (trade.direction === 'LONG' && newSl) {
          shouldUpdate = newSl > Number(trade.current_sl) + 0.00000001;
        } else if (trade.direction === 'SHORT' && newSl) {
          shouldUpdate = newSl < Number(trade.current_sl) - 0.00000001;
        }

        if (shouldUpdate) {
          const isPaper = config.paper_mode ?? (this.sessionState?.config?.paper_mode ?? false);
          if (!isPaper && (this.isRatchetInBackoff(symbol) || this.sessionState?.isBanned?.() || this.sessionState?.isGeoBlocked?.())) {
            return false;
          }

          const prevSl = Number(trade.current_sl);

          if (!this.ratchetBackoffMap.has(symbol)) {
            this.logger.log(`[SL Ratchet] Initiating ratchet for ${symbol}: ${prevSl} → ${newSl} (Milestone ${currentIndex}, Target RR: ${exitRr})`);
            this.recordActiveTradeEvent(
              trade,
              'SL_RATCHET_ATTEMPT',
              `Attempting SL move ${prevSl} → ${newSl} at milestone ${currentIndex} (${exitRr}R).`,
              'info',
              { prevSl, targetSl, newSl, currentIndex, exitRr, currentPrice, maxRr: trade.max_rr_achieved },
              false
            );
          }

          // Acknowledge-then-Update: Update exchange first in live mode
          const updateRes = await this.orderManager.updateStopLoss(trade, newSl, prevSl);

          if (updateRes.success) {
             this.ratchetBackoffMap.delete(symbol);
             const finalSl = updateRes.price || newSl;

             // Acknowledge-then-Commit: Only update local state after exchange confirmation
             this.rrSequenceIndex.set(symbol, currentIndex);
             trade.rr_sequence_index = currentIndex;
             trade.updated_at = new Date();
             trade.current_sl = finalSl;

             // SRE: Live Risk Mitigation.
             // Automatically handles risk release and updates _totalRisk via refreshTradeRisk
             this.refreshTradeRisk(trade, false, currentPrice, config);

             this.logSlAdjustment(trade, prevSl, finalSl, currentIndex, !!updateRes.price && updateRes.price !== newSl);

             // Notify of trade state change for persistence
             this.emitTradeUpdated(trade);
             return true;
          } else {
             this.recordRatchetFailureBackoff(
               trade,
               prevSl,
               newSl,
               updateRes,
               'SL_RATCHET_FAILED',
               `[SL Ratchet] Local state for ${symbol} SL move ${prevSl} → ${newSl} failed on Binance`,
               { targetSl, currentIndex, exitRr, currentPrice }
             );
          }
        } else {
          // Check if current SL is ALREADY at or beyond target SL for this milestone (or at max exchange tick precision newSl)
          const targetDelta = Number(trade.entry_price) * 0.0001;
          const isSlAtOrBeyondTarget: boolean = trade.direction === 'LONG'
            ? (Number(trade.current_sl) >= newSl || Number(trade.current_sl) >= targetSl - Math.max(0.00000001, targetDelta))
            : (Number(trade.current_sl) <= newSl || Number(trade.current_sl) <= targetSl + Math.max(0.00000001, targetDelta));

          if (isSlAtOrBeyondTarget) {
            this.rrSequenceIndex.set(symbol, currentIndex);
            trade.rr_sequence_index = currentIndex;
            trade.updated_at = new Date();
            this.refreshTradeRisk(trade, false, currentPrice, config);
            this.emitTradeUpdated(trade);
          } else {
            this.logger.warn(`[SL Ratchet] ${symbol} milestone ${currentIndex} reached (Peak RR: ${Number(trade.max_rr_achieved).toFixed(2)}), but SL adjustment was constrained (current_sl: ${Number(trade.current_sl)}, targetSl: ${targetSl}, newSl: ${newSl}). Retrying on next tick.`);
            this.recordActiveTradeEvent(
              trade,
              'SL_RATCHET_CONSTRAINED',
              `Milestone ${currentIndex} was reached but the SL could not advance; retry scheduled on the next evaluation.`,
              'warn',
              { currentSl: Number(trade.current_sl), targetSl, attemptedSl: newSl, currentIndex, exitRr, currentPrice, maxRr: trade.max_rr_achieved }
            );
          }
        }
      }
    }
    return false;
  }

  public recordActiveTradeEvent(
    trade: Trade,
    type: string,
    message: string,
    level: 'info' | 'warn' | 'error' = 'info',
    details?: Record<string, any>,
    emitUpdate: boolean = true,
  ): void {
    const events = Array.isArray(trade.active_trade_events) ? trade.active_trade_events : [];
    const lastEvt = events.length > 0 ? events[events.length - 1] : null;
    if (lastEvt && lastEvt.type === type && lastEvt.message === message) {
      return;
    }
    events.push({ timestamp: new Date().toISOString(), level, type, message, details });
    trade.active_trade_events = events.slice(-50);
    if (emitUpdate) {
      this.eventEmitter.emit(ENGINE_EVENTS.TRADE_UPDATED, { trade });
    }
  }

  private logSlAdjustment(
    trade: Trade,
    prevSl: number,
    newSl: number,
    milestoneIndex: number,
    adaptive: boolean = false,
    reasonOverride?: string,
  ): void {
    const reasonText = reasonOverride
      ? reasonOverride
      : (milestoneIndex === -6
        ? 'DEFERRED_CAPACITY'
        : (milestoneIndex === -5
          ? 'SL_OVERRIDE_REMOVED'
          : (milestoneIndex === -4
            ? 'knife_trailing'
            : (milestoneIndex === -2
              ? 'trailing_stop'
              : `RR_sequence_milestone_${milestoneIndex}`))));

    const adjustment = {
      timestamp: new Date().toISOString(),
      prev_sl: prevSl,
      new_sl: newSl,
      reason: reasonText,
      milestone_index: milestoneIndex,
      max_rr_achieved: trade.max_rr_achieved,
      adaptive,
    };

    if (!trade.sl_adjustments) {
      trade.sl_adjustments = [];
    }
    trade.sl_adjustments.push(adjustment);

    this.logger.debug(
      `SL Adjusted for ${trade.symbol}: ${prevSl} → ${newSl} (Reason: ${reasonText})`,
    );

    const eventLevel = reasonText.startsWith('DEFERRED_') ? 'warn' : 'info';
    const eventType = reasonText.startsWith('DEFERRED_') ? 'SL_RATCHET_DEFERRED' : 'SL_CHANGED';
    const eventMessage = reasonText.startsWith('DEFERRED_')
      ? `SL ratchet deferred: ${reasonText.replace('DEFERRED_', '')}. Current SL remains ${newSl}.`
      : `SL changed from ${prevSl} to ${newSl} (${reasonText}).`;
    const events = Array.isArray(trade.active_trade_events) ? trade.active_trade_events : [];
    events.push({
      timestamp: new Date().toISOString(),
      level: eventLevel,
      type: eventType,
      message: eventMessage,
      details: { prevSl, newSl, reason: reasonText, milestoneIndex, maxRr: trade.max_rr_achieved, adaptive }
    });
    trade.active_trade_events = events.slice(-50);
  }

  checkExitConditions(
    symbol: string,
    currentPrice: number,
    config: SessionConfig,
    interval: string = '1m',
  ): { exitOccurred: boolean; exitType: string; exitReason: string } | null {
    const trade = this.trades.get(symbol);
    if (!trade || trade.status !== 'OPEN') return null;

    // Check SL hit
    if (Number(trade.current_sl) && Number(trade.current_sl) > 0) {
      if ((trade.direction === 'LONG' && currentPrice <= Number(trade.current_sl)) ||
          (trade.direction === 'SHORT' && currentPrice >= Number(trade.current_sl))) {

      // CHRONOS: In Live mode, if the stop loss order is already active on the exchange,
      // we must let the exchange execute it authoritatively rather than racing a local market order against it.
      // We only allow local exit trigger if we are in paper mode, OR if the trade lacks an active stop loss order ID.
      const isPaper: boolean = config.paper_mode ?? true;
      if (!isPaper && trade.binance_stop_order_id) {
        this.logger.debug(`[Chronos] ${symbol} price reached SL (${currentPrice} vs ${Number(trade.current_sl)}), but exchange-side SL order ${trade.binance_stop_order_id} is active. Skipping local exit to let exchange execute.`);
        return null;
      }

      const slType = Number(trade.current_sl) === Number(trade.initial_sl) ? 'INITIAL_SL' : (trade.sl_adjustments?.length ? trade.sl_adjustments[trade.sl_adjustments.length - 1].reason : 'ADJUSTED_SL');
      trade.exit_signal_type = 'STOP_LOSS';
      trade.exit_signal_reason = `${slType}: Price ${currentPrice} reached SL ${Number(trade.current_sl)}`;

      return {
        exitOccurred: true,
        exitType: 'CLOSED_SL',
        exitReason: `${EXIT_REASONS.SL_HIT}_${slType}`,
      };
      }
    }

    // Check TP hit
    if (trade.tp != null && trade.direction === 'LONG' && currentPrice >= trade.tp) {
      trade.exit_signal_type = 'TAKE_PROFIT';
      trade.exit_signal_reason = `Price ${currentPrice} >= TP ${trade.tp}`;
      return {
        exitOccurred: true,
        exitType: 'CLOSED_TP',
        exitReason: EXIT_REASONS.TP_HIT,
      };
    }

    if (trade.tp != null && trade.direction === 'SHORT' && currentPrice <= trade.tp) {
      trade.exit_signal_type = 'TAKE_PROFIT';
      trade.exit_signal_reason = `Price ${currentPrice} <= TP ${trade.tp}`;
      return {
        exitOccurred: true,
        exitType: 'CLOSED_TP',
        exitReason: EXIT_REASONS.TP_HIT,
      };
    }

    // Check exit signals
    const { exitTriggered, exitSignalType } = this.orderManager.checkExitSignals(
      symbol,
      trade,
      config,
      interval,
    );

    // Exit signal thresholds are dynamic and can change without any physical SL move.
    // Re-evaluate estimated P&L risk release on every refreshed signal snapshot so
    // USDT/R:R release and re-locking happen in the same engine tick.
    this.refreshTradeRisk(trade, false, currentPrice, config);

    if (exitTriggered) {
      // DYNAMIC MULTI-LAYER ACTIONS: Check if any of the active fired signals trigger a 'close' vs 'lock_sl'
      // BOLT OPTIMIZATION: Single-pass for...in traversal to accumulate keys and check close action without array allocations
      const actions = config.exit_signal_actions || {};
      const statusMap = trade.exit_signals_status || {};
      const firedActiveKeys: string[] = [];
      let hasCloseAction: boolean = false;

      for (const k in statusMap) {
        if (!Object.prototype.hasOwnProperty.call(statusMap, k)) continue;
        const status = statusMap[k];
        if (status && status.fired && status.active) {
          firedActiveKeys.push(k);
          if (!actions[k] || actions[k] === 'close') {
            hasCloseAction = true;
          }
        }
      }

      if (hasCloseAction || config.exit_signal_logic === 'all' || config.exit_signal_logic === 'combo') {
        trade.exit_signal_type = exitSignalType;
        if (exitSignalType === 'combined' || exitSignalType === 'combo') {
          trade.exit_signal_reason = `Combo exit signals triggered: ${config.exit_signals?.join(', ')}`;
        } else {
          const status = trade.exit_signals_status?.[exitSignalType || ''];
          trade.exit_signal_reason = status?.description || `Signal ${exitSignalType} fired`;
        }

        return {
          exitOccurred: true,
          exitType: 'CLOSED_SIGNAL',
          exitReason: `${EXIT_REASONS.SIGNAL}_${exitSignalType?.toUpperCase()}`,
        };
      } else {
        // ONLY lock_sl ACTIONS FIRED: Ratchet Stop Loss instead of market closing position
        for (const sigKey of firedActiveKeys) {
          if (actions[sigKey] === 'lock_sl') {
            const sigStatus = statusMap[sigKey];
            let proposedSlPrice = sigStatus.threshold_is_price && typeof sigStatus.threshold === 'number' && sigStatus.threshold > 0
              ? sigStatus.threshold
              : (typeof sigStatus.value === 'number' && sigStatus.value > 0 ? sigStatus.value : currentPrice);

            if (isNaN(proposedSlPrice) || !isFinite(proposedSlPrice) || proposedSlPrice <= 0) {
              proposedSlPrice = currentPrice; // Fallback to current price if threshold is not price
            }

            // Apply filters & rounding
            const filtered = this.orderManager.applyFilters(symbol, proposedSlPrice, trade.qty, {
              priceRounding: trade.direction === 'LONG' ? 'floor' : 'ceil',
              skipNotionalCheck: true
            });
            let roundedSl = filtered.price;

            // Apply Trailing Stop/Milestone boundary safety buffer
            const bufferPct = config.trailing_guard_buffer_pct ?? CONFIG_LIMITS.TRAILING_GUARD_DEFAULT;
            const buffer = currentPrice * (bufferPct / 100);
            if (trade.direction === 'LONG') {
              roundedSl = Math.min(roundedSl, currentPrice - buffer);
            } else {
              roundedSl = Math.max(roundedSl, currentPrice + buffer);
            }

            // Only update SL if it improves protection
            const minDelta = Number(trade.entry_price) * 0.0001;
            let shouldUpdate: boolean = false;
            if (trade.direction === 'LONG') {
              shouldUpdate = roundedSl > Number(trade.current_sl) + Math.max(0.00000001, minDelta);
            } else {
              shouldUpdate = roundedSl < Number(trade.current_sl) - Math.max(0.00000001, minDelta);
            }

            if (shouldUpdate && !this.orderManager.isRatcheting(symbol)) {
              const prevSl = Number(trade.current_sl);
              this.logger.log(`[Multi-Layer Exit] ${symbol} triggering Lock SL for signal ${sigKey}: ${prevSl} -> ${roundedSl}`);

              this.orderManager.updateStopLoss(trade, roundedSl, prevSl).then(updateRes => {
                if (updateRes.success) {
                  const finalSl = updateRes.price || roundedSl;
                  trade.current_sl = finalSl;
                  trade.updated_at = new Date();
                  this.refreshTradeRisk(trade, false, currentPrice, config);
                  this.logSlAdjustment(trade, prevSl, finalSl, -3, !!updateRes.price && updateRes.price !== roundedSl);
                  this.eventEmitter.emit(ENGINE_EVENTS.TRADE_UPDATED, { trade });
                } else {
                  const errCodeStr = updateRes.errorCode ? ` [Code: ${updateRes.errorCode}]` : '';
                  const errDetail = updateRes.error ? `: ${updateRes.error}` : '';
                  const logMsg = `[Multi-Layer Exit] Lock SL for ${symbol} failed on Binance${errCodeStr}${errDetail}.`;
                  this.logger.warn(logMsg);
                  this.eventEmitter.emit(ENGINE_EVENTS.LOG_MESSAGE, { msg: logMsg, level: 'warn' });
                  this.recordActiveTradeEvent(
                    trade,
                    'SL_LOCK_FAILED',
                    `Lock SL move ${prevSl} → ${roundedSl} for signal ${sigKey} failed on Binance${errCodeStr}${errDetail}.`,
                    'warn',
                    { prevSl, attemptedSl: roundedSl, signal: sigKey, errorCode: updateRes.errorCode, error: updateRes.error }
                  );
                }
              }).catch(err => {
                this.logger.error(`[Multi-Layer Exit] Failed to update SL via lock_sl action for ${symbol}: ${err.message}`);
              });
            }
          }
        }
      }
    }

    return null;
  }

  async closeTrade(
    symbol: string,
    exitPrice: number,
    exitReason: string,
    config?: SessionConfig,
    paperMode?: boolean,
    localOnly?: boolean,
    options: { ignoreBlocked?: boolean; orderId?: string; feesAlreadyAccounted?: boolean; alreadyRealized?: boolean; needsMarketClose?: boolean } = {}
  ): Promise<{ trade: Trade | null; exitOccurred: boolean; closeBlocked?: boolean; error?: string }> {
    // CHRONOS: Fallback to in-flight registry if not in active trades (Race Condition Guard)
    let trade = this.trades.get(symbol);
    let isInFlight: boolean = false;

    if (!trade) {
       trade = this.inFlightEntries.get(symbol);
       if (trade) {
          isInFlight = true;
          this.logger.log(`[Chronos] Found in-flight trade for ${symbol} closure. Local Map recovery active.`);
       }
    }

    if (!trade || trade.status !== 'OPEN' || this.closingSymbols.has(symbol)) {
      return { trade: null, exitOccurred: false };
    }

    this.closingSymbols.add(symbol);

    try {
      if (exitReason === EXIT_REASONS.MANUAL_CLOSE) {
        trade.exit_signal_type = 'MANUAL';
        trade.exit_signal_reason = 'User manually closed position';
      } else if (exitReason === EXIT_REASONS.SESSION_TERMINATED) {
        trade.exit_signal_type = 'SESSION_TERMINATED';
        trade.exit_signal_reason = 'Trading session was stopped by user';
      }

      const result = await this.orderManager.closeTrade(symbol, trade, exitPrice, exitReason, paperMode, localOnly, options);
      if (!result.exitOccurred || !result.trade) {
        this.closingSymbols.delete(symbol);
        return { trade: null, exitOccurred: false, closeBlocked: result.closeBlocked, error: result.error };
      }

      // Remove from tracking after exchange close/recording
      const existing = this.trades.get(symbol);
      this.trades.delete(symbol);
      this.unwatchTickerSymbol(symbol);
      this.activeConfigCache.delete(symbol);
      this.clearInFlight(symbol);
      this.setEntering(symbol, false);
      this.closingSymbols.delete(symbol);
      this.rrSequenceIndex.delete(symbol);
      if (existing) {
        this.lastEmittedMaxRr.delete(existing.id || existing.symbol);
      }
      this.lastEmittedMaxRr.delete(result.trade.id || result.trade.symbol);
      this._activeListCache = null;
      this.recalculateTotalRisk();

      // BOLT: Proactively synchronize SessionState to prevent race conditions in UI/UDS handlers
      this.sessionState.setActiveTrades(Array.from(this.trades.values()));

      this.eventEmitter.emit(ENGINE_EVENTS.WATCHLIST_NEEDS_UPDATE);

      const finalizedExitPrice = result.trade.exit_price || exitPrice;
      const finalizedExitReason = result.trade.exit_reason || exitReason;
      const msg = `Trade closed: ${symbol} Exit=${finalizedExitPrice} P&L=${Number(result.trade.pnl || 0).toFixed(2)} (${Number(result.trade.pnl_pct || 0).toFixed(2)}%) Reason=${finalizedExitReason}`;
      this.logger.log(msg);
      this.eventEmitter.emit(ENGINE_EVENTS.LOG_MESSAGE, { msg, level: 'info' });

      return { trade: result.trade, exitOccurred: true };
    } catch (err) {
      this.logger.error(`Error during closeTrade for ${symbol}: ${err instanceof Error ? err.message : String(err)}`);
      this.closingSymbols.delete(symbol);
      return { trade: null, exitOccurred: false };
    }
  }

  removeTrade(symbol: string): void {
    const existing = this.trades.get(symbol);
    if (existing) {
      const tradeKey = existing.id || existing.symbol;
      this.lastEmittedMaxRr.delete(tradeKey);
      if (this.tradePeakRrSwitchHandled.has(tradeKey)) {
        this.tradePeakRrSwitchHandled.delete(tradeKey);
        const stratLabel = existing.strategy_label || 'Momentum Strategy';
        const currentHits = this.peakRrSwitchHits.get(stratLabel) || 0;
        if (currentHits > 0) {
          this.peakRrSwitchHits.set(stratLabel, currentHits - 1);
        }
      }
    }
    this.trades.delete(symbol);
    this.unwatchTickerSymbol(symbol);
    this.activeConfigCache.delete(symbol);
    this.rrSequenceIndex.delete(symbol);
    this.sessionState.setActiveTrades(Array.from(this.trades.values()));
    this._activeListCache = null;
    this.recalculateTotalRisk();
    this.eventEmitter.emit(ENGINE_EVENTS.WATCHLIST_NEEDS_UPDATE);
  }

  /**
   * SRE: Risk calculation helper.
   * Enforces the "Breakeven Risk Release" rule: risk is 0 if SL is at or beyond entry.
   * Otherwise, risk is based on the initial stop distance.
   */
  public refreshTradeRisk(trade: Trade, skipTotalRiskUpdate: boolean = false, currentPrice?: number, config?: SessionConfig): void {
    const prevRisk = trade.risk_usdt || 0;

    // SRE: Increased tolerance for breakeven detection (0.01% or 0.00000001)
    // to handle exchange-side rounding/flooring that might place SL 1 tick below entry.
    const tolerance = Math.max(0.00000001, Number(trade.entry_price) * 0.0001);

    const activeConfig = config || trade.strategy_config;
    const estPnlReleaseEnabled = Boolean(activeConfig?.release_risk_on_est_pnl_be);

    // SRE: Evaluate whether current_sl is at or better than breakeven
    let isSlAtBreakeven: boolean = false;
    let isSlRemovedInProfit: boolean = false;
    let lockReason = 'ACTIVE_RISK_LOCKED';

    if (Number(trade.current_sl) && Number(trade.current_sl) > 0) {
      isSlAtBreakeven = trade.direction === 'LONG'
        ? Number(trade.current_sl) >= Number(trade.entry_price) - tolerance
        : Number(trade.current_sl) <= Number(trade.entry_price) + tolerance;
      if (isSlAtBreakeven) {
        lockReason = 'SL_AT_BREAKEVEN';
      } else {
        lockReason = 'SL_BELOW_ENTRY';
      }
    } else if (Number(trade.current_sl) === 0 && Number(trade.initial_sl) > 0) {
      // If current_sl was set to 0, risk is only released if SL was adjusted in profit / milestone reached
      if ((trade.rr_sequence_index ?? -1) >= 0 || (trade.sl_adjustments?.length ?? 0) > 0) {
        isSlRemovedInProfit = true;
        lockReason = 'SL_REMOVED_IN_PROFIT';
      }
    }

    // Dynamic Mark Price & Unrealized PnL Evaluation
    const mark = currentPrice || (this.tickerCache?.getPrice ? this.tickerCache.getPrice(trade.symbol) : undefined) || Number(trade.mark_price) || trade.last_price;
    let livePnl = 0;
    if (mark && mark > 0 && Number(trade.entry_price) && trade.qty) {
      livePnl = trade.direction === 'LONG'
        ? (mark - Number(trade.entry_price)) * trade.qty
        : (Number(trade.entry_price) - mark) * trade.qty;
    }

    // Dynamic Estimated Floor Exit PnL Re-evaluation strictly from Ratchet SL and Exit Signal targets
    let estPnl: number | undefined = undefined;

    if (Number(trade.entry_price) && trade.qty) {
      const isLong: boolean = trade.direction === 'LONG';
      const slPrice = Number(trade.current_sl) || trade.sl_price || 0;

      // 1. Calculate PnL guaranteed by ratchet stop loss if SL > 0
      let ratchetPnl: number | undefined = undefined;
      if (slPrice > 0) {
        ratchetPnl = isLong
          ? (slPrice - Number(trade.entry_price)) * trade.qty
          : (Number(trade.entry_price) - slPrice) * trade.qty;
      }

      let maxEstPnl = ratchetPnl;

      // 2. Evaluate PnL from active exit signals / target thresholds
      if (trade.exit_signals_status) {
        for (const key in trade.exit_signals_status) {
          if (!Object.prototype.hasOwnProperty.call(trade.exit_signals_status, key)) continue;
          const sigStatus = (trade.exit_signals_status as Record<string, any>)[key];
          if (!sigStatus) continue;
          const isDelayActive: boolean = typeof sigStatus.remaining_delay === 'number' && sigStatus.remaining_delay > 0;
          if (isDelayActive) continue;

          let sigPnl: number | null = null;
          if (sigStatus.threshold_is_price && typeof sigStatus.threshold === 'number' && sigStatus.threshold > 0) {
            sigPnl = isLong
              ? (sigStatus.threshold - Number(trade.entry_price)) * trade.qty
              : (Number(trade.entry_price) - sigStatus.threshold) * trade.qty;
          }

          if (sigPnl !== null && (maxEstPnl === undefined || sigPnl > maxEstPnl)) {
            maxEstPnl = sigPnl;
          }
        }
      }

      estPnl = maxEstPnl !== undefined ? roundEight(maxEstPnl) : undefined;
      trade.est_pnl_to_realize = estPnl;
    }

    // Evaluate Est. P&L Risk Release against the configured USDT or R:R floor.
    // R:R is normalized by the trade's immutable initial risk, never by the shrinking live risk.
    const releaseMode = activeConfig?.release_risk_est_pnl_mode === 'rr' ? 'rr' : 'usdt';
    const rawEstPnlMin = activeConfig?.release_risk_est_pnl_min_usdt;
    const estPnlThresholdUsdt: number = (
      rawEstPnlMin !== undefined &&
      rawEstPnlMin !== null &&
      (rawEstPnlMin as any) !== '' &&
      Number.isFinite(Number(rawEstPnlMin))
    ) ? Number(rawEstPnlMin) : 0;

    const rawEstPnlMinRr = activeConfig?.release_risk_est_pnl_min_rr;
    const estPnlThresholdRr: number = (
      rawEstPnlMinRr !== undefined &&
      rawEstPnlMinRr !== null &&
      (rawEstPnlMinRr as any) !== '' &&
      Number.isFinite(Number(rawEstPnlMinRr))
    ) ? Number(rawEstPnlMinRr) : 0;
    const derivedInitialRisk = Math.abs(Number(trade.entry_price) - Number(trade.initial_sl)) * Number(trade.qty || 0);
    const initialRiskUsdt = Number(trade.initial_risk_usdt) > 0
      ? Number(trade.initial_risk_usdt)
      : derivedInitialRisk;
    const estPnlRr = estPnl !== undefined && initialRiskUsdt > 0
      ? roundEight(estPnl / initialRiskUsdt)
      : undefined;
    const releaseThresholdReached = releaseMode === 'rr'
      ? estPnlRr !== undefined && estPnlRr >= estPnlThresholdRr
      : estPnl !== undefined && estPnl >= estPnlThresholdUsdt;

    // When Est. P&L Risk Release is enabled, it acts as the authoritative release gate
    // so guard ladder SL ratchets (e.g. 0R BE or +0.2R) do not silently release risk below
    // the user's configured USDT or R:R floor.
    let isRiskReleased: boolean = false;
    if (estPnlReleaseEnabled) {
      if (releaseThresholdReached) {
        isRiskReleased = true;
        const configuredThreshold = releaseMode === 'rr' ? estPnlThresholdRr : estPnlThresholdUsdt;
        lockReason = configuredThreshold === 0
          ? 'EST_PNL_BREAKEVEN'
          : (releaseMode === 'rr' ? 'EST_PNL_RR_THRESHOLD' : 'EST_PNL_THRESHOLD');
      } else if (isSlAtBreakeven || isSlRemovedInProfit) {
        isRiskReleased = false;
        lockReason = 'EST_PNL_BELOW_THRESHOLD';
      }
    } else {
      isRiskReleased = isSlAtBreakeven || isSlRemovedInProfit;
    }

    const isForcedRelease: boolean = trade.strategy_config?.force_risk_release === true || config?.force_risk_release === true;
    if (isForcedRelease) {
      lockReason = 'FORCED_RISK_RELEASE';
    }

    if (isRiskReleased || isForcedRelease) {
      trade.risk_usdt = 0;
      trade.risk_lock_reason = lockReason;
    } else if (isSlAtBreakeven || isSlRemovedInProfit) {
      // SL was ratcheted to breakeven or into profit by the guard ladder, but Est. P&L Risk Release
      // threshold has not been met yet: keep initial risk locked rather than computing 0 from |entry - SL|.
      trade.risk_usdt = roundEight(initialRiskUsdt > 0 ? initialRiskUsdt : prevRisk);
      trade.risk_lock_reason = lockReason;
    } else {
      const slDistance = Math.abs(Number(trade.entry_price) - (Number(trade.current_sl) || Number(trade.initial_sl) || Number(trade.entry_price)));
      trade.risk_usdt = roundEight(slDistance * (trade.qty || 0));
      trade.risk_lock_reason = lockReason;
    }

    if (!skipTotalRiskUpdate && this.trades.has(trade.symbol)) {
      if (prevRisk > 0 && trade.risk_usdt === 0) {
        this._totalRisk = roundEight(Math.max(0, this._totalRisk - prevRisk));
        this.logger.log(`[Risk Mitigation] ${trade.symbol} reached breakeven/release (${lockReason}). Risk released: ${prevRisk} USDT. New Total Risk: ${this._totalRisk}`);
      } else if (prevRisk === 0 && trade.risk_usdt > 0) {
        this._totalRisk = roundEight(this._totalRisk + trade.risk_usdt);
        this.logger.log(`[Risk Mitigation] ${trade.symbol} re-locked risk (${lockReason}): ${trade.risk_usdt} USDT. New Total Risk: ${this._totalRisk}`);
      }
    }
  }

  /**
   * DATA-07: Manual recalculation of total risk to ensure state consistency
   */
  @OnEvent(ENGINE_EVENTS.QUANTITY_SYNC)
  handleQuantitySync(payload: { symbol: string; qty: number }): void {
    const trade = this.trades.get(payload.symbol);
    if (trade && trade.status === 'OPEN') {
      const tradeIdShort8 = (trade.id || 'N/A').substring(0, 8);
      this.logger.log(`[${tradeIdShort8}] [Sync] Synchronizing risk for ${payload.symbol} after quantity update to ${payload.qty}`);

      // Update quantity before risk calculation for consistency
      trade.qty = payload.qty;
      this.refreshTradeRisk(trade, true);
      trade.updated_at = new Date();

      this.recalculateTotalRisk();
      this.eventEmitter.emit(ENGINE_EVENTS.TRADE_UPDATED, { trade });

      // Reactive Watchdog Audit to ensure SL order matches new quantity
      this.eventEmitter.emit('watchdog.reactive_audit', { symbol: payload.symbol });
    }
  }

  recalculateTotalRisk(): void {
    let activeRisk = 0;
    for (const t of this.trades.values()) {
      this.refreshTradeRisk(t, true);
      activeRisk += (t.risk_usdt || 0);
    }
    this._totalRisk = roundEight(activeRisk);

    let pendingRiskSum = 0;
    for (const r of this.pendingRisk.values()) {
      pendingRiskSum += r;
    }
    this._pendingRiskTotal = roundEight(pendingRiskSum);
  }

  /**
   * SRE: State reconciliation for SL ratcheting.
   */
  public reconcileMilestoneFromSl(trade: Trade, slPrice: number, config: SessionConfig): number {
    const risk = Math.abs(Number(trade.entry_price) - Number(trade.initial_sl));
    if (risk <= 0) return trade.rr_sequence_index ?? -1;

    // Floor max_rr_achieved from SL locked profit and hydrate switch state before choosing sequence
    if (slPrice > 0) {
      const slReward = trade.direction === 'LONG'
        ? slPrice - Number(trade.entry_price)
        : Number(trade.entry_price) - slPrice;
      if (slReward > 0) {
        trade.max_rr_achieved = roundEight(Math.max(Number(trade.max_rr_achieved || 0), slReward / risk));
      }
    }
    this.hydratePeakRrSwitchState(trade, config);

    let liveRrSequence = (trade.live_rr_sequence && trade.live_rr_sequence.length > 0) ? trade.live_rr_sequence : (config.live_rr_sequence || []);
    let exitRrSequence = (trade.exit_rr_sequence && trade.exit_rr_sequence.length > 0) ? trade.exit_rr_sequence : (config.exit_rr_sequence || []);

    // Apply Switch logic if mode is enabled and condition met
    if (config.tp_mode === 'exp_rr_seq_switch' && config.peak_rr_switch_threshold) {
      const stratLabel = trade.strategy_label || 'Momentum Strategy';
      const hits = this.peakRrSwitchHits.get(stratLabel) || 0;
      if (hits >= (config.peak_rr_switch_count || 1)) {
        liveRrSequence = config.switched_live_rr_sequence || liveRrSequence;
        exitRrSequence = config.switched_exit_rr_sequence || exitRrSequence;
      }
    }

    let bestIndex = -1; // Default to pre-milestone

    for (let i = 0; i < exitRrSequence.length; i++) {
      const exitRr = exitRrSequence[i];
      let milestoneSl: number;

      if (trade.direction === 'LONG') {
        milestoneSl = Number(trade.entry_price) + risk * exitRr;
        // If exchange SL is at or beyond this milestone (with tiny epsilon for float precision)
        if (slPrice >= milestoneSl - Math.max(0.00000001, milestoneSl * 0.0001)) {
          bestIndex = i;
        }
      } else {
        milestoneSl = Number(trade.entry_price) - risk * exitRr;
        // If exchange SL is at or beyond this milestone
        if (slPrice <= milestoneSl + Math.max(0.00000001, milestoneSl * 0.0001)) {
          bestIndex = i;
        }
      }
    }

    // DATA-07: Reconcile max_rr_achieved to match discovered milestone and re-verify switch state
    if (bestIndex !== -1 && liveRrSequence[bestIndex] !== undefined) {
      trade.max_rr_achieved = roundEight(Math.max(Number(trade.max_rr_achieved || 0), liveRrSequence[bestIndex]));
      this.hydratePeakRrSwitchState(trade, config);
    }

    if (bestIndex !== trade.rr_sequence_index) {
      this.logger.log(`[Reconciliation] ${trade.symbol} reconciling milestone index from SL price: ${trade.rr_sequence_index} -> ${bestIndex}`);
      trade.rr_sequence_index = bestIndex;

      // BOLT: Only update the internal map if this trade is already tracked
      if (this.trades.has(trade.symbol)) {
        this.rrSequenceIndex.set(trade.symbol, bestIndex);
      }
    }

    return bestIndex;
  }

  async checkKnifeTrailingStop(
    symbol: string,
    currentPrice: number,
    config: SessionConfig,
  ): Promise<void> {
    const trade = this.trades.get(symbol);
    if (!trade || trade.status !== 'OPEN' || !trade.is_knife) return;

    const activeConfig = { ...config, ...(trade.strategy_config || {}) } as SessionConfig;
    this.updateTradeRrExtremes(trade, currentPrice, activeConfig);

    const knifeTrailingEnabled: boolean = activeConfig.knife_trailing_enabled ?? true;
    if (!knifeTrailingEnabled) return;

    const risk = Math.abs(Number(trade.entry_price) - Number(trade.initial_sl));
    if (risk <= 0) return;

    const reward = trade.direction === 'LONG' ? currentPrice - Number(trade.entry_price) : Number(trade.entry_price) - currentPrice;
    const liveRr = reward / risk;
    const peakRr = Math.max(trade.max_rr_achieved || 0, liveRr);

    // High-velocity Auto-Ratchet Evaluation
    const beRr = activeConfig.knife_auto_ratchet_be_rr ?? 0.5;
    const lockRr = activeConfig.knife_auto_ratchet_lock_rr ?? 1.0;

    let targetSl = Number(trade.current_sl);
    let ratchetReason = '';

    if (peakRr >= lockRr) {
      const lockedSl = trade.direction === 'LONG' ? Number(trade.entry_price) + (risk * 0.5) : Number(trade.entry_price) - (risk * 0.5);
      if ((trade.direction === 'LONG' && lockedSl > targetSl) || (trade.direction === 'SHORT' && (targetSl === 0 || lockedSl < targetSl))) {
        targetSl = lockedSl;
        ratchetReason = 'knife_auto_ratchet_lock_0.5R';
      }
    } else if (peakRr >= beRr) {
      const beSl = Number(trade.entry_price);
      if ((trade.direction === 'LONG' && beSl > targetSl) || (trade.direction === 'SHORT' && (targetSl === 0 || beSl < targetSl))) {
        targetSl = beSl;
        ratchetReason = 'knife_auto_ratchet_be';
      }
    }

    // High-frequency trailing distance evaluation
    let peakPrice = currentPrice;
    if (trade.direction === 'LONG') {
      const peakFromRr = Number(trade.entry_price) + (risk * peakRr);
      peakPrice = Math.max(currentPrice, peakFromRr);
    } else {
      const peakFromRr = Number(trade.entry_price) - (risk * peakRr);
      peakPrice = Math.min(currentPrice, peakFromRr);
    }

    const distancePct = activeConfig.knife_trailing_distance_pct || 0.5;
    const distance = peakPrice * (distancePct / 100);
    const trailSl = trade.direction === 'LONG' ? peakPrice - distance : peakPrice + distance;

    if (trade.direction === 'LONG' && trailSl > targetSl) {
      targetSl = trailSl;
      if (!ratchetReason) ratchetReason = 'knife_trailing';
    } else if (trade.direction === 'SHORT' && (targetSl === 0 || trailSl < targetSl)) {
      targetSl = trailSl;
      if (!ratchetReason) ratchetReason = 'knife_trailing';
    }

    if (targetSl <= 0 || isNaN(targetSl) || !isFinite(targetSl)) return;

    const filtered = this.orderManager.applyFilters(symbol, targetSl, trade.qty, {
      priceRounding: trade.direction === 'LONG' ? 'floor' : 'ceil',
      skipNotionalCheck: true
    });
    let newSl = filtered.price;

    const isBreached: boolean = trade.direction === 'LONG'
      ? currentPrice <= newSl
      : currentPrice >= newSl;

    if (isBreached && trade.binance_stop_order_type !== 'native_trailing') {
      const prevSl = Number(trade.current_sl);
      const isLong: boolean = trade.direction === 'LONG';
      const isBetterSl: boolean = isLong ? newSl > prevSl : (prevSl === 0 || newSl < prevSl);

      const isPaper: boolean = activeConfig.paper_mode ?? true;
      if (isBetterSl && isPaper) {
        trade.current_sl = newSl;
        trade.updated_at = new Date();
        this.logSlAdjustment(trade, prevSl, newSl, -4, false);
        this.emitTradeUpdated(trade);
      }

      if (!this.closingSymbols.has(symbol)) {
        this.logger.log(`[Knife Engine] Retracement breached trailing SL for ${symbol} (Market: ${currentPrice}, Target SL: ${newSl}, Peak RR: ${peakRr.toFixed(2)}). Triggering trailing stop exit.`);

        this.eventEmitter.emit(ENGINE_EVENTS.EXCHANGE_CLOSE, {
          symbol,
          exitPrice: currentPrice,
          reason: EXIT_REASONS.TRAILING_STOP,
          needsMarketClose: true,
        });
      }
      return;
    }

    const bufferPct = activeConfig.trailing_guard_buffer_pct ?? CONFIG_LIMITS.TRAILING_GUARD_DEFAULT;
    const buffer = currentPrice * (bufferPct / 100);
    if (trade.direction === 'LONG') {
      newSl = Math.min(newSl, currentPrice - buffer);
      if (Number(trade.current_sl) && Number(trade.current_sl) > 0 && newSl < Number(trade.current_sl)) {
        newSl = Number(trade.current_sl);
      }
    } else {
      newSl = Math.max(newSl, currentPrice + buffer);
      if (Number(trade.current_sl) && Number(trade.current_sl) > 0 && newSl > Number(trade.current_sl)) {
        newSl = Number(trade.current_sl);
      }
    }

    const minDelta = Number(trade.entry_price) * 0.0001;
    let shouldUpdate: boolean = false;
    if (trade.direction === 'LONG') {
      shouldUpdate = newSl > (Number(trade.current_sl) || 0) + Math.max(0.00000001, minDelta);
    } else {
      shouldUpdate = !Number(trade.current_sl) || newSl < Number(trade.current_sl) - Math.max(0.00000001, minDelta);
    }

    if (shouldUpdate) {
      const prevSl = Number(trade.current_sl);
      const executionMode = activeConfig.trailing_execution_mode || 'exchange';
      const isLocalExecution = executionMode === 'local' || (activeConfig.paper_mode ?? true);

      if (isLocalExecution) {
        trade.current_sl = newSl;
        trade.updated_at = new Date();
        this.refreshTradeRisk(trade, false, currentPrice, activeConfig);
        this.logSlAdjustment(trade, prevSl, newSl, -4, false);
        this.emitTradeUpdated(trade);
        return;
      }

      if (this.isRatchetInBackoff(symbol) || this.sessionState?.isBanned?.() || this.sessionState?.isGeoBlocked?.()) {
        return;
      }

      if (this.orderManager.isRatcheting(symbol)) {
        this.markDirty(symbol, activeConfig, 'MUTEX_LOCKED');
        this.recordRatchetDeferral(trade, 'MUTEX_LOCKED');
        this.logger.debug(`[Knife Engine] Mutex lock active for ${symbol}, deferring trailing update and recording skip audit.`);
        return;
      }

      const updateRes = await this.orderManager.updateStopLoss(trade, newSl, prevSl);
      if (updateRes.success) {
        this.ratchetBackoffMap.delete(symbol);
        const finalSl = updateRes.price || newSl;
        trade.current_sl = finalSl;
        trade.updated_at = new Date();
        this.refreshTradeRisk(trade, false, currentPrice, activeConfig);
        this.logSlAdjustment(trade, prevSl, finalSl, -4, !!updateRes.price && updateRes.price !== newSl);
        this.emitTradeUpdated(trade);
      } else {
        this.recordRatchetFailureBackoff(
          trade,
          prevSl,
          newSl,
          updateRes,
          'SL_TRAILING_FAILED',
          `[Knife Engine] Knife trailing SL move ${prevSl} → ${newSl} failed on Binance`,
          { type: 'knife_trailing' }
        );
      }
    }
  }

  async checkTrailingStop(
    symbol: string,
    currentPrice: number,
    config: SessionConfig,
  ): Promise<void> {
    const trade = this.trades.get(symbol);
    if (!trade || trade.status !== 'OPEN') return;

    const activeConfig = { ...config, ...(trade.strategy_config || {}) } as SessionConfig;
    this.updateTradeRrExtremes(trade, currentPrice, activeConfig);

    if (await this.handleExitSignalOverrideIfNeeded(trade, config)) {
      return;
    }

    // Optional MFE-Conditional Time Stop (exits stagnant trades after N candles if MFE < min R)
    if (activeConfig.time_stop_enabled === true && !this.closingSymbols.has(symbol)) {
      const entryTsMs = trade.entry_ts instanceof Date
        ? trade.entry_ts.getTime()
        : Number(new Date(trade.entry_ts || 0).getTime()) || 0;
      const riskForMfe = Math.abs(Number(trade.entry_price) - Number(trade.initial_sl));
      const rewardForMfe = trade.direction === 'LONG'
        ? currentPrice - Number(trade.entry_price)
        : Number(trade.entry_price) - currentPrice;
      const liveRrForMfe = riskForMfe > 0 ? rewardForMfe / riskForMfe : 0;
      const mfeCheck = evaluateMfeTimeStop({
        entryTsMs,
        nowMs: Date.now(),
        intervalMs: intervalStringToMs(activeConfig.scan_interval || '5m'),
        maxRrAchieved: Number(trade.max_rr_achieved || 0),
        currentRr: liveRrForMfe,
        timeStopCandles: Number(activeConfig.time_stop_candles ?? 12),
        minMfeR: Number(activeConfig.time_stop_min_mfe_r ?? 0.5),
      });
      if (mfeCheck.triggered) {
        this.logger.log(
          `[TimeStop] ${symbol} reached ${mfeCheck.elapsedCandles}/${mfeCheck.timeStopCandles} candles with MFE ${mfeCheck.peakR.toFixed(2)}R < ${mfeCheck.minMfeR.toFixed(2)}R. Triggering MFE time stop exit.`
        );
        this.eventEmitter.emit(ENGINE_EVENTS.EXCHANGE_CLOSE, {
          symbol,
          exitPrice: currentPrice,
          reason: EXIT_REASONS.TIME_STOP_MFE,
          needsMarketClose: true,
        });
        return;
      }
    }

    const trailingEnabled: boolean = activeConfig.trailing_stop_enabled === true || activeConfig.sl_type === 'trailing';
    if (!trailingEnabled) return;

    const risk = Math.abs(Number(trade.entry_price) - Number(trade.initial_sl));
    const reward = trade.direction === 'LONG' ? currentPrice - Number(trade.entry_price) : Number(trade.entry_price) - currentPrice;
    const liveRr = risk > 0 ? reward / risk : 0;

    const peakRr = Math.max(trade.max_rr_achieved || 0, liveRr);

    // Trailing Activation R:R Threshold Check against peakRr so activation stays latched.
    // When trailing_activation_rr <= 0 (default), require positive peak progress (peakRr > 0)
    // so an immediate adverse tick after entry cannot tighten initial_sl inside the loss zone.
    const activationRr = Number(activeConfig.trailing_activation_rr || 0);
    if (activationRr > 0) {
      if (risk > 0 && peakRr < activationRr) {
        return;
      }
    } else if (risk > 0 && peakRr <= 0) {
      return;
    }

    // Diagnostic Coincident Threshold Logging
    const currentMilestoneIdx = this.rrSequenceIndex.get(symbol) ?? -1;
    if (currentMilestoneIdx >= 0) {
      this.logger.log(`[Coincident Threshold] Milestone and trailing both eligible this tick for ${symbol} @ peakRr=${peakRr.toFixed(2)} (Milestone Index: ${currentMilestoneIdx})`);
    }

    // Determine Peak Price for trailing calculation
    let peakPrice = currentPrice;
    if (risk > 0) {
      if (trade.direction === 'LONG') {
        const peakFromRr = Number(trade.entry_price) + (risk * peakRr);
        peakPrice = Math.max(currentPrice, peakFromRr);
      } else {
        const peakFromRr = Number(trade.entry_price) - (risk * peakRr);
        peakPrice = Math.min(currentPrice, peakFromRr);
      }
    }

    let distance = 0;
    if (activeConfig.trailing_stop_type === 'rr') {
      const rr = activeConfig.trailing_stop_rr || 1.0;
      if (risk > 0) {
        distance = risk * rr;
      } else {
        const distancePct = activeConfig.trailing_stop_distance_pct || 1.0;
        distance = peakPrice * (distancePct / 100);
      }
    } else {
      const distancePct = activeConfig.trailing_stop_distance_pct || 1.0;
      distance = peakPrice * (distancePct / 100);
    }

    let prospectiveSl: number;
    if (trade.direction === 'LONG') {
      prospectiveSl = peakPrice - distance;
    } else {
      prospectiveSl = peakPrice + distance;
    }

    if (isNaN(prospectiveSl) || !isFinite(prospectiveSl) || prospectiveSl <= 0) {
      this.logger.debug(`[TrailingStop] Prospective SL ${prospectiveSl} for ${symbol} is invalid or non-positive. Skipping trailing stop update.`);
      return;
    }

    // With default activationRr <= 0, never let trailing cut inside the initial_sl loss zone
    // before the trailing stop has at least reached breakeven (entry_price).
    const entryPriceNum = Number(trade.entry_price);
    if (activationRr <= 0 && risk > 0 && entryPriceNum > 0) {
      const atOrBeyondBreakeven = trade.direction === 'LONG'
        ? prospectiveSl >= entryPriceNum
        : prospectiveSl <= entryPriceNum;
      if (!atOrBeyondBreakeven) {
        return;
      }
    }

    const filtered = this.orderManager.applyFilters(symbol, prospectiveSl, trade.qty, {
      priceRounding: trade.direction === 'LONG' ? 'floor' : 'ceil',
      skipNotionalCheck: true
    });
    let newSl = filtered.price;

    // Check if market price has breached prospective SL (or current_sl)
    const isBreached: boolean = trade.direction === 'LONG'
      ? currentPrice <= newSl
      : currentPrice >= newSl;

    if (isBreached && trade.binance_stop_order_type !== 'native_trailing') {
      const prevSl = Number(trade.current_sl);
      const isLong: boolean = trade.direction === 'LONG';
      const isBetterSl: boolean = isLong ? newSl > prevSl : (prevSl === 0 || newSl < prevSl);

      const isPaper: boolean = activeConfig.paper_mode ?? true;
      const executionMode = activeConfig.trailing_execution_mode || 'exchange';
      const isLocalExecution = executionMode === 'local' || isPaper;

      if (isBetterSl && isLocalExecution) {
        trade.current_sl = newSl;
        trade.updated_at = new Date();
        this.logSlAdjustment(trade, prevSl, newSl, -2, false);
        this.emitTradeUpdated(trade);
      }

      if (!this.closingSymbols.has(symbol)) {
        this.logger.log(`[TrailingStop] Retracement breached trailing SL for ${symbol} (Market: ${currentPrice}, Target SL: ${newSl}, Peak RR: ${peakRr.toFixed(2)}). Triggering trailing stop exit.`);

        this.eventEmitter.emit(ENGINE_EVENTS.EXCHANGE_CLOSE, {
          symbol,
          exitPrice: currentPrice,
          reason: EXIT_REASONS.TRAILING_STOP,
          needsMarketClose: true,
        });
      }
      return;
    }

    const bufferPct = activeConfig.trailing_guard_buffer_pct ?? CONFIG_LIMITS.TRAILING_GUARD_DEFAULT;
    const buffer = currentPrice * (bufferPct / 100);

    if (trade.direction === 'LONG') {
      newSl = Math.min(newSl, currentPrice - buffer);
      if (Number(trade.current_sl) && Number(trade.current_sl) > 0 && newSl < Number(trade.current_sl)) {
        newSl = Number(trade.current_sl);
      }
    } else {
      newSl = Math.max(newSl, currentPrice + buffer);
      if (Number(trade.current_sl) && Number(trade.current_sl) > 0 && newSl > Number(trade.current_sl)) {
        newSl = Number(trade.current_sl);
      }
    }

    const minDelta = Number(trade.entry_price) * 0.0001;
    let shouldUpdate: boolean = false;

    if (trade.direction === 'LONG') {
      shouldUpdate = newSl > (Number(trade.current_sl) || 0) + Math.max(0.00000001, minDelta);
    } else {
      shouldUpdate = !Number(trade.current_sl) || newSl < Number(trade.current_sl) - Math.max(0.00000001, minDelta);
    }

    if (shouldUpdate) {
      const prevSl = Number(trade.current_sl);
      const executionMode = activeConfig.trailing_execution_mode || 'exchange';
      const isLocalExecution = executionMode === 'local' || (activeConfig.paper_mode ?? true);

      if (isLocalExecution) {
        // LOCAL TRAILING: Track stop purely in memory against real-time ticker stream.
        // Zero REST order cancellations / replacements to exchange.
        // Market close order will be dispatched when isBreached occurs.
        trade.current_sl = newSl;
        trade.updated_at = new Date();
        this.refreshTradeRisk(trade, false, currentPrice, activeConfig);
        this.logSlAdjustment(trade, prevSl, newSl, -2, false);
        this.emitTradeUpdated(trade);
        return;
      }

      if (this.isRatchetInBackoff(symbol) || this.sessionState?.isBanned?.() || this.sessionState?.isGeoBlocked?.()) {
        return;
      }

      if (this.orderManager.isRatcheting(symbol)) {
        this.markDirty(symbol, activeConfig, 'MUTEX_LOCKED');
        this.recordRatchetDeferral(trade, 'MUTEX_LOCKED');
        this.logger.debug(`[TrailingStop] Mutex lock active for ${symbol}, deferring trailing update and recording skip audit.`);
        return;
      }

      const updateRes = await this.orderManager.updateStopLoss(trade, newSl, prevSl);

      if (updateRes.success) {
        this.ratchetBackoffMap.delete(symbol);
        const finalSl = updateRes.price || newSl;
        trade.current_sl = finalSl;
        trade.updated_at = new Date();
        this.refreshTradeRisk(trade, false, currentPrice, activeConfig);
        this.logSlAdjustment(trade, prevSl, finalSl, -2, !!updateRes.price && updateRes.price !== newSl);
        this.emitTradeUpdated(trade);
      } else {
        this.recordRatchetFailureBackoff(
          trade,
          prevSl,
          newSl,
          updateRes,
          'SL_TRAILING_FAILED',
          `[TrailingStop] Trailing SL move ${prevSl} → ${newSl} failed on Binance`,
          { type: 'trailing_stop' }
        );
      }
    }
  }
}
