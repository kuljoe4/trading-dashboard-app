import { Injectable, Logger, BadRequestException, Optional, ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { getHeapStatistics } from 'node:v8';
import { OnEvent } from '@nestjs/event-emitter';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { SessionConfig, SingleSymbolConfig } from '../models/SessionConfig';
import { StrategyPreset as StrategyPresetEntity } from '../models/entities/StrategyPreset.entity';
import { ENGINE_CONSTANTS } from '../models/constants';
import { SignalEngineService } from './signalEngine';
import { KlineStoreService, Candle } from './kline_store.service';
import { ReplayCandleHistory, packReplayCandles, buildReplayTimestampTimeline, findReplayIndex } from './backtest-candle-history';
import { BinanceClientFactory } from '../lib/binanceClientFactory';
import { roundTo } from '../lib/math';
import { AdaptiveRiskTracker, AdaptiveRiskDecision, RiskScalingMode, RegimeState } from './adaptive-risk.util';
import { computeAtrSwingStop, evaluateMfeTimeStop, intervalStringToMs, computeWeightedSignalScore } from './regime-pullback.util';
import { resolveStrategyConfig } from './strategyConfig';
import { MTF_INTERVALS } from './mtf-correlation.util';
import {
  resolveBacktestStepInterval,
  evaluateBacktestExitSignals,
  computeBacktestActiveRisk,
  computeEffectiveMaxOpenTrades,
  applyKnifeAutoRatchet,
  isTimestampInTradingWindows,
  isEntryBlockedByFrequencyCaps,
  computeAntiWhipsawCooldownMs,
  passesAfterOpportunityTiming,
  passesFeeDragGate,
  evaluateBacktestMtfGuards,
  SupersetCandleCacheEntry,
  buildCandleCacheKey,
  lookupSupersetCandleCache,
  storeSupersetCandleCache,
  advanceExtraTimeframeCursors,
  materializeTimeAlignedMap,
  computeScanMomentumPct,
  computeSignedScanMomentumPct,
  resolveBacktestAllowedEntrySides,
  computeMinHistoryWindowBars,
  BoundedRejectionBuffer,
  BacktestRejectionEntry,
  MAX_RECENT_REJECTIONS,
  MAX_RECENT_SIGNAL_MISSES,
  resolveLiveReplayEntrySides, isLiveReplayCooldownBlocked, ReplayClosedTrade,
  HistoricalFundingEvent, fundingCashflow, adverseFill,
} from './backtest-parity.util';
import { IsOptional, IsObject, ValidateNested, IsArray, IsString, IsNumber, Min, Max, IsBoolean, ArrayMaxSize, MaxLength, Matches } from 'class-validator';
import { Type } from 'class-transformer';

export interface BacktestTradeDto {
  id: string;
  symbol: string;
  strategy_label: string;
  direction: 'LONG' | 'SHORT';
  entry_price: number;
  exit_price: number;
  initial_sl?: number;
  final_sl?: number;
  tp_price?: number | null;
  entry_ts: number;
  exit_ts: number;
  holding_duration_ms?: number;
  qty: number;
  pnl: number;
  pnl_pct: number;
  realized_fee: number;
  funding_pnl?: number;
  funding_fee?: number;
  rr: number;
  peak_rr?: number;
  initial_risk_usdt?: number;
  exit_reason: string;
  is_knife?: boolean;
  risk_scaling_mode?: RiskScalingMode;
  risk_multiplier?: number;
  risk_step?: number;
  regime_state?: RegimeState;
  martingale_multiplier?: number;
  martingale_step?: number;
  martingale_threshold_reset?: boolean;
  candles?: Candle[];
}

export interface EquityCurvePoint {
  timestamp: number;
  balance: number;
  equity: number;
  drawdown: number;
  drawdownPct: number;
}

export interface BacktestSymbolPerformanceDto {
  symbol: string;
  totalTrades: number;
  wins: number;
  losses: number;
  winRate: number;
  totalPnl: number;
  profitFactor: number;
  isRecommended: boolean;
  forceClosedTrades?: number;
  closedOnlyPnl?: number;
}

export interface BacktestEntryFunnelDto {
  barsEvaluated: number;
  scannerBlocked: number;
  tradingWindowBlocked: number;
  frequencyCapBlocked: number;
  totalSlGuardBlocked: number;
  totalRiskCeilingBlocked: number;
  maxOpenTradesBlocked: number;
  cooldownBlocked: number;
  afterOpportunityBlocked: number;
  signalBlocked: number;
  mtfSyncBlocked: number;
  mtfCorrBlocked: number;
  signalScoreBlocked: number;
  equityDepletedBlocked: number;
  slBoundsBlocked: number;
  feeDragBlocked: number;
  sizingBlocked: number;
  entriesOpened: number;
}

export interface BacktestExitEventsDto {
  slHits: number;
  slBreakevenHits: number;
  tpHits: number;
  timeStopHits: number;
  exitSignalCloses: number;
  exitSignalSlLocks: number;
  forceCloses: number;
}

export interface BacktestSymbolCoverageDto {
  symbol: string;
  candles: number;
  warmup: number;
  simBars: number;
  firstTs: number;
  lastTs: number;
  extraTimeframes?: Record<string, number>;
}

export type BacktestRejectionEntryDto = BacktestRejectionEntry;

export interface BacktestDiagnosticsDto {
  schemaVersion: 'bt_diag_v1';
  scanInterval: string;
  stepInterval: string;
  useGlobalScanner: boolean;
  takerFeeRatePerSide: number;
  fundingModeled: boolean;
  liveParity?: boolean;
  fundingEvents?: number;
  totalFundingPnl?: number;
  replayLimitations?: string[];
  slippageModeledPct: number;
  requestedSymbols: string[];
  loadedSymbols: string[];
  skippedSymbols: string[];
  requiredTimeframes: string[];
  timeline: {
    bars: number;
    startTs: number | null;
    endTs: number | null;
  };
  symbolCoverage: BacktestSymbolCoverageDto[];
  entryFunnel: BacktestEntryFunnelDto;
  exitEvents: BacktestExitEventsDto;
  rejectionsCappedAt?: number;
  recentRejections?: BacktestRejectionEntryDto[];
  recentSignalMisses?: BacktestRejectionEntryDto[];
}

export interface BacktestResultDto {
  totalTrades: number;
  wins: number;
  losses: number;
  winRate: number;
  totalPnl: number;
  pnlPct: number;
  profitFactor: number;
  maxDrawdown: number;
  maxDrawdownPct: number;
  sharpeRatio: number;
  expectancy: number;
  avgTradePnl: number;
  avgWin: number;
  avgLoss: number;
  startingBalance: number;
  endingBalance: number;
  totalFees: number;
  executionTimeMs: number;
  forceClosedTradesCount?: number;
  forceClosedPnl?: number;
  closedOnlyPnl?: number;
  config: SessionConfig;
  equityCurve: EquityCurvePoint[];
  symbolPerformance: BacktestSymbolPerformanceDto[];
  trades: BacktestTradeDto[];
  diagnostics?: BacktestDiagnosticsDto;
}

export interface BacktestProgressEvent {
  phase: 'fetching' | 'simulating' | 'finalizing';
  pct: number;
  symbol?: string;
  interval?: string;
  message?: string;
  symbolsDone: number;
  symbolsTotal: number;
  barsProcessed: number;
  barsTotal: number;
  tradesClosed: number;
  openPositions: number;
  runningPnl: number;
  elapsedMs: number;
  etaMs: number | null;
}

export interface BacktestRunOptions {
  onProgress?: (event: BacktestProgressEvent) => void;
  signal?: AbortSignal;
}

export class RunBacktestDto {
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => SessionConfig)
  config?: SessionConfig;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  presetId?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(20)
  variantIndex?: number;

  @IsOptional()
  @IsString()
  @MaxLength(10)
  @Matches(/^(1m|3m|5m|15m|30m|1h|2h|4h|6h|8h|12h|1d|3d|1w|1M)$/, {
    message: 'scanInterval must be a valid Binance kline interval',
  })
  scanInterval?: string;

  // SEC-SENTINEL: Defense-in-depth array size, string length, and character-level gating
  // Prevents Denial of Service (DoS) via massive symbol arrays and script/header injection vectors
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  @ArrayMaxSize(50, { message: 'symbols array cannot exceed 50 items' })
  @MaxLength(20, { each: true, message: 'Symbol cannot exceed 20 characters' })
  @Matches(/^[a-zA-Z0-9_\-]{3,20}$/, { each: true, message: 'Symbols must contain only alphanumeric characters, underscores, or hyphens and be at least 3 characters long' })
  symbols?: string[];

  @IsOptional()
  @IsNumber()
  @Min(1)
  @Max(730)
  days?: number;

  @IsOptional()
  @IsNumber()
  @Min(10)
  @Max(100000000, { message: 'startingBalance cannot exceed 100,000,000' })
  startingBalance?: number;

  @IsOptional()
  @IsBoolean()
  useGlobalScanner?: boolean;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(4102444800000)
  startTs?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(4102444800000)
  endTs?: number;

  @IsOptional()
  @IsBoolean()
  includeTradeCandles?: boolean;

  /** Opt-in to cost-aware replay. Dashboard requests it by default; API callers retain legacy mode. */
  @IsOptional()
  @IsBoolean()
  liveParity?: boolean;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(1)
  feePctPerSide?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(5)
  slippagePctPerSide?: number;

  @IsOptional()
  @IsString()
  @Matches(/^(1m|5m|15m|1h)$/)
  replayInterval?: string;
}

interface ExtraTimeframeState {
  interval: string;
  intervalMs: number;
  candles: ReplayCandleHistory;
  warmup: number;
  minWindowBars?: number;
  cursor: number;
  formingBar: Candle | null;
}

interface SimulatedPosition {
  id: string;
  symbol: string;
  direction: 'LONG' | 'SHORT';
  entry_price: number;
  entry_ts: number;
  entry_index?: number;
  qty: number;
  initial_sl: number;
  current_sl: number;
  tp_price: number | null;
  risk_usdt: number;
  initial_risk_usdt: number;
  active_risk_usdt: number;
  peak_rr: number;
  is_knife?: boolean;
  funding_pnl?: number;
  trigger_candle_low?: number;
  trigger_candle_high?: number;
  trigger_candle_time?: number;
  trigger_candle_timeframe?: string;
  risk_scaling_mode?: RiskScalingMode;
  risk_multiplier?: number;
  risk_step?: number;
  regime_state?: RegimeState;
  martingale_threshold_reset?: boolean;
}

interface HistoricalFetchResult {
  candles: Candle[];
  httpStatus?: number;
  errorMessage?: string;
}

@Injectable()
export class BacktestService {
  private readonly logger = new Logger(BacktestService.name);
  private readonly candleCacheMap = new Map<string, SupersetCandleCacheEntry>();
  private readonly fundingCache = new Map<string, { from: number; to: number; fetchedAt: number; events: HistoricalFundingEvent[] }>();
  private totalCachedCandles = 0;
  // The production image runs with a 320 MiB old-space limit. Keep the
  // cache and working set well below that so the live engine has headroom.
  private readonly MAX_CACHED_CANDLES = getHeapStatistics().heap_size_limit <= 600 * 1024 ** 2 ? 80_000 : 500_000;
  private backtestRunning = false;
  private readonly REPLAY_BUDGET_MESSAGE = 'Replay exceeds the safe historical-data budget for this server. Reduce the period or pair count, or choose a coarser replay interval (active signal timeframes still apply).';
  private readonly MAX_CACHE_ENTRIES = 200;
  private readonly MAX_TRADES_WITH_CANDLES = 250;
  private readonly CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes cache TTL for instant backtest reruns
  private static readonly VALID_INTERVAL_RE = /^(1m|3m|5m|15m|30m|1h|2h|4h|6h|8h|12h|1d|3d|1w|1M)$/;

  constructor(
    private readonly signalEngine: SignalEngineService,
    private readonly klineStore: KlineStoreService,
    private readonly binanceClientFactory: BinanceClientFactory,
    @Optional()
    @InjectRepository(StrategyPresetEntity)
    private readonly presetRepository?: Repository<StrategyPresetEntity>,
  ) {}

  @OnEvent('engine.minimize_memory')
  public clearCache(): void {
    this.candleCacheMap.clear();
    this.fundingCache.clear();
    this.totalCachedCandles = 0;
  }

  @OnEvent('engine.periodic_memory_cleanup')
  public pruneExpiredCache(now: number = Date.now()): number {
    let removed = 0;
    for (const [k, v] of this.fundingCache) {
      if (now - v.fetchedAt > this.CACHE_TTL_MS) this.fundingCache.delete(k);
    }
    for (const [k, v] of this.candleCacheMap.entries()) {
      if (now - v.fetchedAt > this.CACHE_TTL_MS) {
        this.totalCachedCandles = Math.max(0, this.totalCachedCandles - v.candles.length);
        this.candleCacheMap.delete(k);
        removed++;
      }
    }
    return removed;
  }

  public getCacheStats(): { entries: number; totalCandles: number; maxCandles: number; maxEntries: number } {
    return {
      entries: this.candleCacheMap.size,
      totalCandles: this.totalCachedCandles,
      maxCandles: this.MAX_CACHED_CANDLES,
      maxEntries: this.MAX_CACHE_ENTRIES,
    };
  }

  private putCandleCache(cacheKey: string, candles: Candle[], now: number, exhausted: boolean = false): void {
    this.totalCachedCandles = storeSupersetCandleCache(
      this.candleCacheMap,
      this.totalCachedCandles,
      cacheKey,
      candles,
      now,
      exhausted,
      {
        maxCandles: this.MAX_CACHED_CANDLES,
        maxEntries: this.MAX_CACHE_ENTRIES,
        ttlMs: this.CACHE_TTL_MS,
      },
    );
  }

  public async runBacktest(dto: RunBacktestDto, options?: BacktestRunOptions): Promise<BacktestResultDto> {
    if (this.backtestRunning) {
      throw new ConflictException('A backtest is already running. Wait for it to finish or cancel it before starting another.');
    }
    this.backtestRunning = true;
    try {
      return await this.executeBacktest(dto, options);
    } finally {
      this.backtestRunning = false;
    }
  }

  private replayRssHeadroom(): number {
    // Typed arrays count against container RSS even though they are not JS
    // old-space objects. On a small heap without an observable cgroup limit,
    // assume a conservative 512 MiB container rather than unlimited memory.
    const limit = process.constrainedMemory?.() || (getHeapStatistics().heap_size_limit <= 600 * 1024 ** 2 ? 512 * 1024 ** 2 : Infinity);
    return limit - process.memoryUsage.rss();
  }

  private getReplayCandleBudget(): number {
    const heap = getHeapStatistics();
    const conservativeCap = heap.heap_size_limit <= 600 * 1024 ** 2 ? 1_050_000 : 2_000_000;
    // Packed rows are 57 bytes, but fetch buffers, decoded windows, funding,
    // trade summaries and the shared live engine need extra memory. Check
    // separately against remaining V8 space and container RSS.
    const heapAvailable = Math.max(0, heap.total_available_size - 96 * 1024 ** 2);
    const rssAvailable = Math.max(0, this.replayRssHeadroom() - 96 * 1024 ** 2);
    return Math.min(conservativeCap, Math.floor(heapAvailable / 64), Math.floor(rssAvailable / 112));
  }

  private assertReplayMemoryHeadroom(): void {
    if (getHeapStatistics().total_available_size < 48 * 1024 ** 2 || this.replayRssHeadroom() < 48 * 1024 ** 2) {
      this.clearCache();
      throw new ServiceUnavailableException('Backtest stopped to protect the live engine from high memory usage. Reduce the period or pair count and retry.');
    }
  }

  private async executeBacktest(dto: RunBacktestDto, options?: BacktestRunOptions): Promise<BacktestResultDto> {
    const startMs = Date.now();
    const onProgress = options?.onProgress;
    const signal = options?.signal;
    let lastProgressEmitMs = 0;

    const checkAborted = () => {
      if (signal?.aborted) {
        const err = new Error('Backtest cancelled');
        err.name = 'AbortError';
        throw err;
      }
    };

    const emitProgress = (event: BacktestProgressEvent, force = false) => {
      if (!onProgress) return;
      const now = Date.now();
      if (!force && now - lastProgressEmitMs < 150) return;
      lastProgressEmitMs = now;
      try {
        onProgress(event);
      } catch {
        // Ignore subscriber errors so simulation never crashes on disconnect
      }
    };

    let config = dto.config ? Object.assign(new SessionConfig(), dto.config) : new SessionConfig();

    // 0. Resolve Strategy Preset or Strategy Variant if specified
    if (dto.presetId && this.presetRepository) {
      try {
        const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(dto.presetId);
        const preset = await this.presetRepository.findOne({
          where: isUuid ? [{ id: dto.presetId }, { name: dto.presetId }] : { name: dto.presetId },
        });
        if (preset && preset.config) {
          // Preset provides base strategy; explicit dto.config overrides deep-merge signal_params & signal_timeframes
          config = dto.config
            ? Object.assign(new SessionConfig(), resolveStrategyConfig(preset.config as SessionConfig, dto.config))
            : Object.assign(new SessionConfig(), preset.config);
          this.logger.log(`Backtest resolving preset "${preset.name}" (${dto.presetId})`);
        }
      } catch (err) {
        this.logger.warn(`Could not resolve presetId "${dto.presetId}": ${err instanceof Error ? err.message : String(err)}`);
      }
    } else if (dto.variantIndex !== undefined && dto.variantIndex >= 0 && Array.isArray(config.strategy_variants) && config.strategy_variants[dto.variantIndex]) {
      const variant = config.strategy_variants[dto.variantIndex];
      config = Object.assign(new SessionConfig(), resolveStrategyConfig(config, variant as Partial<SessionConfig>));
      this.logger.log(`Backtest resolving strategy variant #${dto.variantIndex} "${config.strategy_label}"`);
    }

    const presetBt = config.backtest_config && typeof config.backtest_config === 'object'
      ? config.backtest_config
      : undefined;

    // Explicit scanInterval override from RunBacktestDto takes precedence, then preset backtest_config, then strategy scan_interval
    if (dto.scanInterval && BacktestService.VALID_INTERVAL_RE.test(dto.scanInterval)) {
      config.scan_interval = dto.scanInterval;
    } else if (presetBt?.scan_interval && BacktestService.VALID_INTERVAL_RE.test(presetBt.scan_interval)) {
      config.scan_interval = presetBt.scan_interval;
    }

    const windowStartTs = Number.isFinite(Number(dto.startTs)) && Number(dto.startTs) > 0
      ? Number(dto.startTs)
      : null;
    const windowEndTs = Number.isFinite(Number(dto.endTs)) && Number(dto.endTs) > 0
      ? Number(dto.endTs)
      : null;
    const includeTradeCandles = dto.includeTradeCandles !== false;

    const derivedDaysFromWindow = windowStartTs
      ? Math.ceil(Math.max(86_400_000, Date.now() - windowStartTs) / 86_400_000)
      : null;
    const presetDays = Number.isFinite(Number(presetBt?.days)) && Number(presetBt?.days) >= 1
      ? Number(presetBt!.days)
      : null;
    const days = Math.min(Math.max(dto.days || derivedDaysFromWindow || presetDays || 14, 1), 730);
    const presetStartBal = Number.isFinite(Number(presetBt?.starting_balance)) && Number(presetBt?.starting_balance) >= 10
      ? Number(presetBt!.starting_balance)
      : null;
    const startingBalance = Math.max(dto.startingBalance || presetStartBal || 10000, 10);
    const scanInterval = config.scan_interval || '5m';
    const scanIntervalMs = this.parseIntervalToMs(scanInterval);

    // Resolve single-symbol solo monitors (including custom per-symbol config overrides)
    const singleSymbolMap = new Map<string, SingleSymbolConfig>();
    if (Array.isArray(config.single_symbol_configs)) {
      for (const ssc of config.single_symbol_configs) {
        if (ssc && ssc.enabled !== false && typeof ssc.symbol === 'string' && ssc.symbol.trim()) {
          singleSymbolMap.set(ssc.symbol.trim().toUpperCase(), ssc);
        }
      }
    }

    // 1. Resolve Target Symbols (explicit dto.symbols > preset backtest_config.symbols > config.symbols + single_symbol_configs > default basket)
    let symbols: string[];
    if (dto.symbols && dto.symbols.length > 0) {
      symbols = dto.symbols;
    } else if (Array.isArray(presetBt?.symbols) && presetBt.symbols.length > 0) {
      symbols = presetBt.symbols;
    } else {
      const combined: string[] = [];
      if (Array.isArray(config.symbols)) combined.push(...config.symbols);
      for (const soloSym of singleSymbolMap.keys()) {
        combined.push(soloSym);
      }
      symbols = combined.length > 0
        ? Array.from(new Set(combined))
        : ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT'];
    }

    // Ensure all symbols end with USDT (USDT Quote Pair Filtering Standard)
    symbols = Array.from(new Set(symbols.map(s => s.trim().toUpperCase()).filter(s => s.endsWith('USDT'))));
    if (symbols.length === 0) {
      symbols = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'];
    }

    const restBase = config.trading_mode === 'testnet'
      ? ENGINE_CONSTANTS.BINANCE_TESTNET_REST_URL
      : (process.env.BINANCE_REST_BASE || ENGINE_CONSTANTS.BINANCE_REST_BASE);

    // Build per-symbol effective configs (deep-merging single_symbol_configs.custom_config via resolveStrategyConfig)
    const symbolConfigMap = new Map<string, SessionConfig>();
    for (const symbol of symbols) {
      const ssc = singleSymbolMap.get(symbol);
      if (ssc?.use_custom_config && ssc.custom_config) {
        const merged = Object.assign(
          new SessionConfig(),
          resolveStrategyConfig(config, ssc.custom_config as Partial<SessionConfig>),
        );
        if (dto.scanInterval && BacktestService.VALID_INTERVAL_RE.test(dto.scanInterval)) {
          merged.scan_interval = dto.scanInterval;
        } else if (presetBt?.scan_interval && BacktestService.VALID_INTERVAL_RE.test(presetBt.scan_interval)) {
          merged.scan_interval = presetBt.scan_interval;
        }
        symbolConfigMap.set(symbol, merged);
      } else {
        symbolConfigMap.set(symbol, config);
      }
    }

    // Step simulation on the fastest active timeframe across signals/SL/scan_interval so lower-TF signals never lose granularity
    const liveParity = dto.liveParity === true;
    let stepInterval = resolveBacktestStepInterval(
      Array.from(symbolConfigMap.values()),
      scanInterval,
      (tf) => this.parseIntervalToMs(tf),
    );
    // Sample higher-timeframe signals/exits at least hourly (or faster for
    // small cohorts). Never silently relax an already faster signal interval.
    if (liveParity) {
      const replayTf = dto.replayInterval || (days <= 30 && symbols.length <= 10 ? '5m' : '1h');
      if (this.parseIntervalToMs(replayTf) < this.parseIntervalToMs(stepInterval)) stepInterval = replayTf;
    }
    const intervalMs = this.parseIntervalToMs(stepInterval);
    // Account for every required timeframe (including warmup) before any
    // exchange fetch. Counting only the base interval permits an oversized
    // multi-timeframe job to exhaust the shared 320 MiB production heap.
    const requestedBaseBars = Math.ceil(days * 86_400_000 / intervalMs);
    this.pruneExpiredCache();
    let plannedRows = 0;
    for (const symCfg of symbolConfigMap.values()) {
      const baseCount = requestedBaseBars + this.getWarmupForInterval(symCfg, stepInterval, true) + 2;
      if (baseCount > 215_000) throw new BadRequestException(this.REPLAY_BUDGET_MESSAGE);
      plannedRows += baseCount;
      const extra = this.collectRequiredIntervals(symCfg, scanInterval);
      extra.delete(stepInterval);
      for (const tf of extra) {
        const tfWarmup = Math.max(this.getWarmupForInterval(symCfg, tf, false),
          liveParity && tf === symCfg.scan_interval ? Math.max(3, symCfg.scan_lookback || 3) + 1 : 0);
        const count = Math.ceil(baseCount * intervalMs / this.parseIntervalToMs(tf)) + tfWarmup + 5;
        if (count > 215_000) throw new BadRequestException(this.REPLAY_BUDGET_MESSAGE);
        plannedRows += count;
      }
      if (liveParity) {
        // Budget conservatively for hourly funding observations, which are
        // smaller than candle rows but still occupy retained heap.
        plannedRows += Math.ceil(days * 24 / 4);
      }
    }
    const candleBudget = this.getReplayCandleBudget();
    if (plannedRows > candleBudget) {
      throw new BadRequestException(this.REPLAY_BUDGET_MESSAGE + ` Requested approximately ${plannedRows.toLocaleString()} rows; safe budget ${candleBudget.toLocaleString()}.`);
    }

    this.logger.log(`Starting Backtest over ${days} days (scan=${scanInterval}, step=${stepInterval}) for ${symbols.length} symbol(s) [${symbols.join(', ')}]...`);

    // 2. Fetch Historical Klines per Symbol (base interval + any multi-timeframe intervals)
    const symbolCandlesMap = new Map<string, ReplayCandleHistory>();
    const symbolExtraTfMap = new Map<string, Map<string, ExtraTimeframeState>>();
    const symbolWarmupMap = new Map<string, number>();
    const symbolMinWindowMap = new Map<string, number>();

    let lastFetchHttpStatus: number | undefined;
    let lastFetchError: string | undefined;
    const warmupFailures: string[] = [];
    const skippedSymbols: string[] = [];
    const requiredTimeframesSet = new Set<string>([stepInterval, scanInterval]);

    emitProgress({
      phase: 'fetching',
      pct: 1,
      symbol: symbols[0],
      interval: scanInterval,
      message: `Fetching ${symbols[0]} (1/${symbols.length}) · ${scanInterval} candles…`,
      symbolsDone: 0,
      symbolsTotal: symbols.length,
      barsProcessed: 0,
      barsTotal: 0,
      tradesClosed: 0,
      openPositions: 0,
      runningPnl: 0,
      elapsedMs: Date.now() - startMs,
      etaMs: null,
    }, true);

    let fetchedCount = 0;
    let reservedRows = 0;
    const reserveRows = (count: number) => {
      reservedRows += count;
      // A discontinuous history can extend the actual higher-timeframe
      // request beyond the preflight estimate. Recheck before each fetch.
      if (count > 215_000 || reservedRows > candleBudget) {
        throw new BadRequestException(this.REPLAY_BUDGET_MESSAGE);
      }
    };
    for (const symbol of symbols) {
      checkAborted();
      this.assertReplayMemoryHeadroom();
      if (fetchedCount > 0) {
        const preFetchPct = Math.max(2, Math.min(34, Math.round(((fetchedCount + 0.15) / symbols.length) * 35)));
        emitProgress({
          phase: 'fetching',
          pct: preFetchPct,
          symbol,
          interval: scanInterval,
          message: `Fetching ${symbol} (${fetchedCount + 1}/${symbols.length}) · ${scanInterval} candles…`,
          symbolsDone: fetchedCount,
          symbolsTotal: symbols.length,
          barsProcessed: 0,
          barsTotal: 0,
          tradesClosed: 0,
          openPositions: 0,
          runningPnl: 0,
          elapsedMs: Date.now() - startMs,
          etaMs: null,
        }, true);
      }
      const symCfg = symbolConfigMap.get(symbol) || config;
      const baseWarmup = this.getWarmupForInterval(symCfg, stepInterval, true);
      const baseMinWindow = computeMinHistoryWindowBars(symCfg, stepInterval, intervalMs, baseWarmup);
      const totalCandlesNeeded = Math.ceil((days * 24 * 60 * 60 * 1000) / intervalMs) + baseWarmup + 2;

      reserveRows(totalCandlesNeeded);
      const baseRes = await this.fetchHistoricalCandles(symbol, stepInterval, totalCandlesNeeded, restBase, {
        signal,
        onBatchProgress: ({ batch, totalBatches, loaded, needed, pausedForRateLimit, waitSec }) => {
          const batchFrac = totalBatches > 0 ? Math.min(1, batch / totalBatches) : 0;
          const pct = Math.max(2, Math.min(34, Math.round(((fetchedCount + batchFrac * 0.5) / symbols.length) * 35)));
          const msg = pausedForRateLimit
            ? `Waiting ${waitSec ?? 15}s for Binance rate-limit reset (${symbol} ${stepInterval} · ${loaded.toLocaleString()}/${needed.toLocaleString()} bars)…`
            : `Fetching ${symbol} (${fetchedCount + 1}/${symbols.length}) · ${stepInterval} batch ${batch}/${totalBatches} (${loaded.toLocaleString()} bars)…`;
          emitProgress({
            phase: 'fetching',
            pct,
            symbol,
            interval: stepInterval,
            message: msg,
            symbolsDone: fetchedCount,
            symbolsTotal: symbols.length,
            barsProcessed: loaded,
            barsTotal: needed,
            tradesClosed: 0,
            openPositions: 0,
            runningPnl: 0,
            elapsedMs: Date.now() - startMs,
            etaMs: null,
          }, Boolean(pausedForRateLimit));
        },
      });
      this.assertReplayMemoryHeadroom();
      if (baseRes.httpStatus) lastFetchHttpStatus = baseRes.httpStatus;
      if (baseRes.errorMessage) lastFetchError = baseRes.errorMessage;

      // Keep the native cache immutable. Exits and final liquidation must also
      // respect the requested last candle, not just the entry gate.
      if (windowEndTs !== null || liveParity) {
        const end = Math.min(windowEndTs ?? Infinity, Date.now());
        baseRes.candles = baseRes.candles.filter(c =>
          c.time <= end && (!liveParity || c.time + intervalMs - 1 <= end));
      }
      if (liveParity && baseRes.candles.length <= baseWarmup) {
        throw new BadRequestException(`Cost-aware backtest unavailable: insufficient ${symbol} ${stepInterval} history.`);
      }
      if (baseRes.candles.length > baseWarmup) {
        symbolCandlesMap.set(symbol, packReplayCandles(baseRes.candles, Math.max(baseWarmup * 2, baseMinWindow)));
        symbolWarmupMap.set(symbol, baseWarmup);
        symbolMinWindowMap.set(symbol, baseMinWindow);

        // Fetch any additional timeframes referenced by scan_interval, signal_timeframes, sl_lookback_timeframe, htf_breakout, MTF guards, etc.
        const extraIntervals = this.collectRequiredIntervals(symCfg, scanInterval);
        extraIntervals.add(scanInterval);
        extraIntervals.delete(stepInterval);

        if (extraIntervals.size > 0) {
          const tfStateMap = new Map<string, ExtraTimeframeState>();
          const spanMs = baseRes.candles.length >= 2
            ? Math.max(days * 24 * 60 * 60 * 1000, baseRes.candles[baseRes.candles.length - 1].time - baseRes.candles[0].time)
            : days * 24 * 60 * 60 * 1000;

          let extraIdx = 0;
          for (const tf of extraIntervals) {
            requiredTimeframesSet.add(tf);
            checkAborted();
            this.assertReplayMemoryHeadroom();
            extraIdx++;
            const tfPct = Math.max(
              2,
              Math.min(34, Math.round(((fetchedCount + 0.5 + (extraIdx / (extraIntervals.size + 1)) * 0.45) / symbols.length) * 35))
            );
            emitProgress({
              phase: 'fetching',
              pct: tfPct,
              symbol,
              interval: tf,
              message: `Fetching ${symbol} ${tf} context (${fetchedCount + 1}/${symbols.length})…`,
              symbolsDone: fetchedCount,
              symbolsTotal: symbols.length,
              barsProcessed: 0,
              barsTotal: 0,
              tradesClosed: 0,
              openPositions: 0,
              runningPnl: 0,
              elapsedMs: Date.now() - startMs,
              etaMs: null,
            });
            const tfMs = this.parseIntervalToMs(tf);
            const tfWarmup = Math.max(this.getWarmupForInterval(symCfg, tf, false),
              liveParity && tf === symCfg.scan_interval ? Math.max(3, symCfg.scan_lookback || 3) + 1 : 0);
            const tfMinWindow = computeMinHistoryWindowBars(symCfg, tf, tfMs, tfWarmup);
            const tfNeeded = Math.ceil(spanMs / tfMs) + tfWarmup + 5;
            reserveRows(tfNeeded);
            const tfRes = await this.fetchHistoricalCandles(symbol, tf, tfNeeded, restBase, {
              signal,
              onBatchProgress: ({ batch, totalBatches, loaded, needed, pausedForRateLimit, waitSec }) => {
                const batchFrac = totalBatches > 0 ? Math.min(1, batch / totalBatches) : 0;
                const symProgress = (extraIdx - 1 + batchFrac) / (extraIntervals.size + 1);
                const pct = Math.max(2, Math.min(34, Math.round(((fetchedCount + 0.5 + symProgress * 0.45) / symbols.length) * 35)));
                const msg = pausedForRateLimit
                  ? `Waiting ${waitSec ?? 15}s for Binance rate-limit reset (${symbol} ${tf} · ${loaded.toLocaleString()}/${needed.toLocaleString()} bars)…`
                  : `Fetching ${symbol} ${tf} batch ${batch}/${totalBatches} (${fetchedCount + 1}/${symbols.length})…`;
                emitProgress({
                  phase: 'fetching',
                  pct,
                  symbol,
                  interval: tf,
                  message: msg,
                  symbolsDone: fetchedCount,
                  symbolsTotal: symbols.length,
                  barsProcessed: loaded,
                  barsTotal: needed,
                  tradesClosed: 0,
                  openPositions: 0,
                  runningPnl: 0,
                  elapsedMs: Date.now() - startMs,
                  etaMs: null,
                }, Boolean(pausedForRateLimit));
              },
            });
            this.assertReplayMemoryHeadroom();
            if (liveParity && tfRes.candles.length <= tfWarmup) {
              throw new BadRequestException(`Cost-aware backtest unavailable: insufficient ${symbol} ${tf} history for signal warmup.`);
            }
            if (tfRes.candles.length > 0) {
              tfStateMap.set(tf, {
                interval: tf,
                intervalMs: tfMs,
                candles: packReplayCandles(tfRes.candles, Math.max(tfWarmup * 2, tfMinWindow)),
                warmup: tfWarmup,
                minWindowBars: tfMinWindow,
                cursor: 0,
                formingBar: null,
              });
            }
          }
          if (tfStateMap.size > 0) {
            symbolExtraTfMap.set(symbol, tfStateMap);
          }
        }
      } else if (baseRes.candles.length > 0) {
        const reason = `${symbol}: ${baseRes.candles.length}/${baseWarmup + 1} candles on ${stepInterval}`;
        warmupFailures.push(reason);
        skippedSymbols.push(reason);
      } else {
        skippedSymbols.push(`${symbol}: 0 candles fetched on ${stepInterval}${baseRes.errorMessage ? ` (${baseRes.errorMessage})` : ''}`);
      }
      fetchedCount++;
      const elapsed = Date.now() - startMs;
      const fetchPct = Math.max(2, Math.min(35, Math.round((fetchedCount / symbols.length) * 35)));
      const nextSymbol = symbols[fetchedCount];
      emitProgress({
        phase: 'fetching',
        pct: fetchPct,
        symbol: nextSymbol || symbol,
        interval: scanInterval,
        message: nextSymbol
          ? `Loaded ${symbol} (${fetchedCount}/${symbols.length}) · Next: ${nextSymbol}`
          : `Loaded all ${fetchedCount}/${symbols.length} pairs · Preparing replay…`,
        symbolsDone: fetchedCount,
        symbolsTotal: symbols.length,
        barsProcessed: 0,
        barsTotal: 0,
        tradesClosed: 0,
        openPositions: 0,
        runningPnl: 0,
        elapsedMs: elapsed,
        etaMs: null,
      }, true);
    }

    if (symbolCandlesMap.size === 0) {
      if (lastFetchHttpStatus === 451) {
        throw new BadRequestException(
          'Binance returned HTTP 451 (Regional Geo-Restriction) while fetching historical candles. Configure a Proxy URL in Settings or switch to Testnet mode.'
        );
      }
      if (lastFetchHttpStatus === 429 || lastFetchHttpStatus === 418) {
        throw new BadRequestException(
          `Binance rate limit active (HTTP ${lastFetchHttpStatus}) while fetching historical candles. Please retry shortly.`
        );
      }
      if (warmupFailures.length > 0) {
        throw new BadRequestException(
          `Insufficient historical candle data for indicator warmup (${warmupFailures.slice(0, 3).join(', ')}). Try shorter indicator periods, a longer listing, or a lower timeframe.`
        );
      }
      throw new BadRequestException(
        lastFetchError
          ? `Insufficient historical candle data retrieved for backtesting (${lastFetchError}).`
          : 'Insufficient historical candle data retrieved for backtesting.'
      );
    }

    this.assertReplayMemoryHeadroom();
    // 3. Build chronologically aligned multi-symbol timestamp timeline (prevents index skew across symbols)
    const timelineTimestamps = buildReplayTimestampTimeline(symbolCandlesMap, symbolWarmupMap);
    const nextReplayIndices = new Map<string, number>();
    for (const symbol of symbolCandlesMap.keys()) {
      nextReplayIndices.set(symbol, Math.max(1, symbolWarmupMap.get(symbol) || 1));
    }

    // The fetch includes two buffer bars beyond indicator warm-up. Anchor
    // every symbol to one common horizon even if some histories are shorter.
    const requestedBars = Math.ceil(days * 86_400_000 / intervalMs);
    const lastReplayBar = timelineTimestamps[timelineTimestamps.length - 1] ?? 0;
    const entryStartTs = windowStartTs ?? (lastReplayBar - (requestedBars - 1) * intervalMs);

    // Public signed funding history, strictly bounded to the replay window.
    // Do not quietly substitute zero funding if historical data cannot be obtained.
    const fundingBySymbol = new Map<string, HistoricalFundingEvent[]>();
    const fundingCursor = new Map<string, number>();
    if (liveParity) {
      for (const [symbol, candles] of symbolCandlesMap) {
        checkAborted();
        this.assertReplayMemoryHeadroom();
        const from = Math.max(entryStartTs, candles[symbolWarmupMap.get(symbol) || 1].time);
        const to = candles[candles.length - 1].time + intervalMs - 1;
        if (from <= to) {
          emitProgress({ phase: 'fetching', pct: 35, symbol,
            message: `Fetching ${symbol} actual funding history…`, symbolsDone: symbolCandlesMap.size,
            symbolsTotal: symbols.length, barsProcessed: 0, barsTotal: 0,
            tradesClosed: 0, openPositions: 0, runningPnl: 0, elapsedMs: Date.now()-startMs, etaMs: null });
          fundingBySymbol.set(symbol, await this.fetchHistoricalFunding(symbol, from, to, restBase, signal));
        }
      }
    }

    // 4. Run Event-Driven Candle Simulation
    let balance = startingBalance;
    let peakBalance = balance;
    let maxDrawdown = 0;
    let maxDrawdownPct = 0;
    let totalFees = 0;
    let totalFundingPnl = 0;
    let fundingEvents = 0;

    const closedTrades: BacktestTradeDto[] = [];
    const activePositions = new Map<string, SimulatedPosition>();
    const lastExitBySymbol = new Map<string, { time: number; reason: string }>();
    const entryTimestamps: number[] = [];
    const replayClosedBySymbol = new Map<string, ReplayClosedTrade[]>();
    const equityCurve: EquityCurvePoint[] = [];

    // Lightweight O(1) parity & gate funnel counters (zero per-bar allocation)
    const entryFunnel: BacktestEntryFunnelDto = {
      barsEvaluated: 0,
      scannerBlocked: 0,
      tradingWindowBlocked: 0,
      frequencyCapBlocked: 0,
      totalSlGuardBlocked: 0,
      totalRiskCeilingBlocked: 0,
      maxOpenTradesBlocked: 0,
      cooldownBlocked: 0,
      afterOpportunityBlocked: 0,
      signalBlocked: 0,
      mtfSyncBlocked: 0,
      mtfCorrBlocked: 0,
      signalScoreBlocked: 0,
      equityDepletedBlocked: 0,
      slBoundsBlocked: 0,
      feeDragBlocked: 0,
      sizingBlocked: 0,
      entriesOpened: 0,
    };
    const exitEvents: BacktestExitEventsDto = {
      slHits: 0,
      slBreakevenHits: 0,
      tpHits: 0,
      timeStopHits: 0,
      exitSignalCloses: 0,
      exitSignalSlLocks: 0,
      forceCloses: 0,
    };
    const recentRejections = new BoundedRejectionBuffer(MAX_RECENT_REJECTIONS);
    const recentSignalMisses = new BoundedRejectionBuffer(MAX_RECENT_SIGNAL_MISSES);

    // Switch state for backtesting (tracks active hit count)
    let activeSwitchHits = 0;
    const tradesContributingToSwitch = new Set<string>();

    // Taker fee rate (0.04% per side)
    const TAKER_FEE_RATE = liveParity ? (dto.feePctPerSide ?? 0.05) / 100 : 0.0004;
    const slippagePct = liveParity ? (dto.slippagePctPerSide ?? 0.05) : 0;

    // Respect explicit dto.useGlobalScanner; otherwise fall back to preset backtest_config, then strategy's global_scanner_enabled setting
    const useGlobalScanner = dto.useGlobalScanner !== undefined
      ? Boolean(dto.useGlobalScanner)
      : (presetBt?.use_global_scanner !== undefined
          ? Boolean(presetBt.use_global_scanner)
          : (config.global_scanner_enabled !== false));

    const totalSimBars = Math.max(1, timelineTimestamps.length);
    const simStartMs = Date.now();
    let lastYieldMs = simStartMs;
    const activeSymbolsCount = symbolCandlesMap.size;

    // Lazily materialize aligned TF maps per symbol only when exit/entry/correlation logic actually evaluates them
    const latestSymbolAlignedMaps = new Map<string, Map<string, Candle[]>>();
    const alignedMapBuiltAtTs = new Map<string, number>();
    const lastSeenIndexBySymbol = new Map<string, number>();
    const lastSeenTsBySymbol = new Map<string, number>();
    const lastCloseBySymbol = new Map<string, number>();
    const getAlignedTfMap = (sym: string): Map<string, Candle[]> | undefined => {
      const extraTfStates = symbolExtraTfMap.get(sym);
      if (!extraTfStates || extraTfStates.size === 0) return undefined;
      const seenTs = lastSeenTsBySymbol.get(sym);
      if (seenTs === undefined) return undefined;
      if (alignedMapBuiltAtTs.get(sym) === seenTs) {
        return latestSymbolAlignedMaps.get(sym);
      }
      const symCandles = symbolCandlesMap.get(sym);
      const symIdx = lastSeenIndexBySymbol.get(sym);
      if (!symCandles || symIdx === undefined) return undefined;
      const symWarmup = symbolWarmupMap.get(sym) || 1;
      const symMinWindow = symbolMinWindowMap.get(sym);
      const built = this.materializeTimeAlignedMap(
        stepInterval,
        symCandles,
        symIdx,
        symWarmup,
        extraTfStates,
        symMinWindow,
      );
      latestSymbolAlignedMaps.set(sym, built);
      alignedMapBuiltAtTs.set(sym, seenTs);
      return built;
    };

    // O(1)-step adaptive risk trackers keyed by strategy label (zero extra memory per bar)
    const adaptiveTrackers = new Map<string, AdaptiveRiskTracker>();
    const getAdaptiveTracker = (cfgForSymbol: SessionConfig): AdaptiveRiskTracker => {
      const label = cfgForSymbol.strategy_label || 'Momentum Strategy';
      let tracker = adaptiveTrackers.get(label);
      if (!tracker) {
        tracker = new AdaptiveRiskTracker(cfgForSymbol);
        adaptiveTrackers.set(label, tracker);
      }
      return tracker;
    };

    emitProgress({
      phase: 'simulating',
      pct: 36,
      interval: stepInterval,
      message: `Replaying ${totalSimBars.toLocaleString()} ${stepInterval} candles across ${activeSymbolsCount} pair${activeSymbolsCount === 1 ? '' : 's'}…`,
      symbolsDone: activeSymbolsCount,
      symbolsTotal: symbols.length,
      barsProcessed: 0,
      barsTotal: totalSimBars,
      tradesClosed: 0,
      openPositions: 0,
      runningPnl: 0,
      elapsedMs: simStartMs - startMs,
      etaMs: null,
    }, true);

    try {
      for (let tIdx = 0; tIdx < timelineTimestamps.length; tIdx++) {
        const currentTs = timelineTimestamps[tIdx];
        let unrealizedPnlTotal = 0;

        // Pre-advance zero-lookahead multi-timeframe cursors & forming bars in O(1) without allocating slices
        for (const [symbol, candles] of symbolCandlesMap) {
          const { next, index: i } = findReplayIndex(candles, nextReplayIndices.get(symbol)!, currentTs);
          nextReplayIndices.set(symbol, next);
          if (i === undefined) continue;
          lastSeenIndexBySymbol.set(symbol, i);
          lastSeenTsBySymbol.set(symbol, currentTs);
          lastCloseBySymbol.set(symbol, candles[i].close);
          const extraTfStates = symbolExtraTfMap.get(symbol);
          if (extraTfStates && extraTfStates.size > 0) {
            this.advanceExtraTimeframeCursors(intervalMs, candles[i], extraTfStates);
          }
        }

        // Evaluate each symbol at exact timestamp currentTs
        for (const [symbol, candles] of symbolCandlesMap) {
          if (lastSeenTsBySymbol.get(symbol) !== currentTs) continue;
          const i = lastSeenIndexBySymbol.get(symbol)!;
          const symWarmup = symbolWarmupMap.get(symbol) || 1;

          const symCfg = symbolConfigMap.get(symbol) || config;
          const currentCandle = candles[i];
          const decisionTs = liveParity ? currentTs + intervalMs - 1 : currentTs;
          const effectiveScan = liveParity ? (symCfg.scan_interval || scanInterval) : scanInterval;

          // A. Evaluate Active Position on this symbol
          const pos = activePositions.get(symbol);
          // Accrue funding before this bar's exits/entries. Events within a
          // sampled bar have uncertain ordering versus stops; diagnostics disclose it.
          const events = fundingBySymbol.get(symbol);
          if (events) {
            let cursor = fundingCursor.get(symbol) || 0;
            while (cursor < events.length && events[cursor].time <= decisionTs) {
              const event = events[cursor++];
              if (pos && event.time > pos.entry_ts) {
                const cashflow = fundingCashflow(pos.direction, pos.qty, event);
                pos.funding_pnl = (pos.funding_pnl || 0) + cashflow;
                balance += cashflow;
                totalFundingPnl += cashflow;
                fundingEvents++;
              }
            }
            fundingCursor.set(symbol, cursor);
          }
          if (pos) {
            let closed = false;
            let exitPrice = currentCandle.close;
            let exitReason = '';
            let latestExitDetails: Record<string, any> | undefined;

            // 1. Check Stop Loss breach
            if (pos.direction === 'LONG') {
              if (currentCandle.low <= pos.current_sl) {
                closed = true;
                exitPrice = liveParity ? Math.min(pos.current_sl, currentCandle.open) : pos.current_sl;
                exitReason = pos.current_sl >= pos.entry_price ? 'STOP_LOSS_BREAKEVEN' : 'STOP_LOSS';
              }
            } else { // SHORT
              if (currentCandle.high >= pos.current_sl) {
                closed = true;
                exitPrice = liveParity ? Math.max(pos.current_sl, currentCandle.open) : pos.current_sl;
                exitReason = pos.current_sl <= pos.entry_price ? 'STOP_LOSS_BREAKEVEN' : 'STOP_LOSS';
              }
            }

            // 2. Check Fixed TP reach
            if (!closed && pos.tp_price !== null) {
              if (pos.direction === 'LONG' && currentCandle.high >= pos.tp_price) {
                closed = true;
                exitPrice = pos.tp_price;
                exitReason = 'TAKE_PROFIT';
              } else if (pos.direction === 'SHORT' && currentCandle.low <= pos.tp_price) {
                closed = true;
                exitPrice = pos.tp_price;
                exitReason = 'TAKE_PROFIT';
              }
            }

            // 3. Trailing Ratchet SL logic, Knife Auto-Ratchet, Peak RR & MFE Time-Stop
            if (!closed) {
              const candleExtremeReward = pos.direction === 'LONG'
                ? currentCandle.high - pos.entry_price
                : pos.entry_price - currentCandle.low;
              const slDist = Math.abs(pos.entry_price - pos.initial_sl);
              const extremeRr = slDist > 0 ? (candleExtremeReward / slDist) : 0;
              if (extremeRr > pos.peak_rr) pos.peak_rr = extremeRr;

              const oldSl = pos.current_sl;
              // Knife-Catch Auto-Ratchet Milestones (BE & +0.5R lock)
              if (pos.is_knife && (!liveParity || symCfg.knife_trailing_enabled !== false)) {
                applyKnifeAutoRatchet(pos, symCfg);
              }

              // Live evaluates both independent trailing systems, even for a tagged knife.
              // The legacy replay used only one path. Disabling knife does not disable ordinary trailing.
              const trailModes = liveParity ? [false, ...(pos.is_knife && symCfg.knife_trailing_enabled !== false ? [true] : [])] : [!!pos.is_knife];
              for (const knifeMode of trailModes) {
                const trailingEnabled = knifeMode
                  ? symCfg.knife_trailing_enabled !== false
                  : (symCfg.trailing_stop_enabled === true || symCfg.sl_type === 'trailing');
                const trailingDistancePct = knifeMode
                  ? (symCfg.knife_trailing_distance_pct ?? 0.5)
                  : (symCfg.trailing_stop_distance_pct ?? 1.0);

                if (trailingEnabled) {
                  const activationRr = symCfg.trailing_activation_rr || 0;
                  let activationMet = true;
                  const initialRisk = Math.abs(pos.entry_price - pos.initial_sl);

                  if (activationRr > 0 && !knifeMode) {
                    if (initialRisk > 0) {
                      activationMet = pos.peak_rr >= activationRr;
                    }
                  } else if (!knifeMode && initialRisk > 0) {
                    activationMet = pos.peak_rr > 0;
                  }

                  if (activationMet) {
                    let trailSl = pos.current_sl;

                    const peakPrice = pos.direction === 'LONG'
                      ? (initialRisk > 0 ? Math.max(currentCandle.high, pos.entry_price + initialRisk * pos.peak_rr) : currentCandle.high)
                      : (initialRisk > 0 ? Math.min(currentCandle.low, pos.entry_price - initialRisk * pos.peak_rr) : currentCandle.low);

                    if (!knifeMode && symCfg.trailing_stop_type === 'rr' && initialRisk > 0) {
                      const rrDist = initialRisk * (symCfg.trailing_stop_rr || 1.0);
                      trailSl = pos.direction === 'LONG'
                        ? peakPrice - rrDist
                        : peakPrice + rrDist;
                    } else if (trailingDistancePct > 0) {
                      const dist = peakPrice * (trailingDistancePct / 100);
                      trailSl = pos.direction === 'LONG'
                        ? peakPrice - dist
                        : peakPrice + dist;
                    }

                    const breakevenGuarded = !knifeMode && activationRr <= 0 && initialRisk > 0 && pos.entry_price > 0
                      ? (pos.direction === 'LONG' ? trailSl >= pos.entry_price : trailSl <= pos.entry_price)
                      : true;

                    if (breakevenGuarded) {
                      if (pos.direction === 'LONG') {
                        if (trailSl > pos.current_sl) {
                          pos.current_sl = trailSl;
                        }
                      } else { // SHORT
                        if (trailSl < pos.current_sl) {
                          pos.current_sl = trailSl;
                        }
                      }
                    }
                  }
                }

              }

              // Handle Switch Hit Tracking
              if (symCfg.tp_mode === 'exp_rr_seq_switch' && symCfg.peak_rr_switch_threshold) {
                if (pos.peak_rr >= symCfg.peak_rr_switch_threshold && !tradesContributingToSwitch.has(pos.id)) {
                  tradesContributingToSwitch.add(pos.id);
                  activeSwitchHits++;
                }
              }

              // Ratchet SL on Exponential RR sequence milestone (uses immutable initial_risk_usdt)
              if ((symCfg.tp_mode === 'exp_rr_seq' || symCfg.tp_mode === 'exp_rr_seq_switch') && symCfg.live_rr_sequence && symCfg.exit_rr_sequence) {
                let liveSeq = symCfg.live_rr_sequence;
                let exitSeq = symCfg.exit_rr_sequence;
                if (symCfg.tp_mode === 'exp_rr_seq_switch' && activeSwitchHits >= (symCfg.peak_rr_switch_count || 1)) {
                  liveSeq = symCfg.switched_live_rr_sequence || liveSeq;
                  exitSeq = symCfg.switched_exit_rr_sequence || exitSeq;
                }
                const riskPerUnit = pos.qty > 0 ? (pos.initial_risk_usdt / pos.qty) : slDist;
                for (let k = 0; k < liveSeq.length; k++) {
                  if (pos.peak_rr >= liveSeq[k]) {
                    const targetExitRr = exitSeq[k] !== undefined ? exitSeq[k] : 0;
                    const newSl = pos.direction === 'LONG'
                      ? pos.entry_price + (targetExitRr * riskPerUnit)
                      : pos.entry_price - (targetExitRr * riskPerUnit);

                    if (pos.direction === 'LONG' && newSl > pos.current_sl) {
                      pos.current_sl = newSl;
                    } else if (pos.direction === 'SHORT' && newSl < pos.current_sl) {
                      pos.current_sl = newSl;
                    }
                  }
                }
              }

              if (liveParity && pos.current_sl !== oldSl) {
                const breached = pos.direction === 'LONG'
                  ? currentCandle.close <= pos.current_sl : currentCandle.close >= pos.current_sl;
                if (breached) {
                  closed = true;
                  exitPrice = currentCandle.close;
                  exitReason = pos.direction === 'LONG' ? (pos.current_sl >= pos.entry_price ? 'STOP_LOSS_BREAKEVEN' : 'STOP_LOSS')
                    : (pos.current_sl <= pos.entry_price ? 'STOP_LOSS_BREAKEVEN' : 'STOP_LOSS');
                } else {
                  // Live guard keeps a newly updated stop away from the market, without loosening the previous stop.
                  const buffer = currentCandle.close * (symCfg.trailing_guard_buffer_pct ?? 0.03) / 100;
                  pos.current_sl = pos.direction === 'LONG'
                    ? Math.max(oldSl, Math.min(pos.current_sl, currentCandle.close - buffer))
                    : Math.min(oldSl, Math.max(pos.current_sl, currentCandle.close + buffer));
                }
              }

              // MFE Time-Stop Evaluation (exits stagnant trades that fail to reach min MFE R within N candles)
              if (!closed && (symCfg as any).time_stop_enabled === true) {
                const closeReward = pos.direction === 'LONG'
                  ? currentCandle.close - pos.entry_price
                  : pos.entry_price - currentCandle.close;
                const currentRr = slDist > 0 ? closeReward / slDist : 0;
                const tsTf = (symCfg as any).time_stop_timeframe;
                const tsIntervalMs = tsTf && tsTf !== 'default'
                  ? intervalStringToMs(tsTf)
                  : this.parseIntervalToMs(effectiveScan);
                const timeStopRes = evaluateMfeTimeStop({
                  entryTsMs: pos.entry_ts,
                  nowMs: decisionTs,
                  intervalMs: tsIntervalMs,
                  maxRrAchieved: pos.peak_rr,
                  currentRr,
                  timeStopCandles: (symCfg as any).time_stop_candles,
                  minMfeR: (symCfg as any).time_stop_min_mfe_r,
                });
                if (timeStopRes.triggered) {
                  closed = true;
                  exitPrice = currentCandle.close;
                  exitReason = `TIME_STOP_MFE (${timeStopRes.elapsedCandles}c < ${timeStopRes.minMfeR}R)`;
                }
              }
            }

            // 4. Check Exit Signals via SignalEngineService + Exit Delays / Actions / Override
            const hasExitSignals = Boolean((symCfg.exit_signals && symCfg.exit_signals.length > 0) || symCfg.trigger_candle_exit_enabled);
            if (!closed && hasExitSignals) {
              const alignedTfMap = getAlignedTfMap(symbol);
              const exitCheck = this.evaluateSignalOnSlice(
                symbol,
                symCfg,
                effectiveScan,
                pos.direction,
                'exit',
                candles,
                i,
                symWarmup,
                alignedTfMap,
                pos,
                symbolMinWindowMap.get(symbol),
              );
              latestExitDetails = exitCheck.details;
              const exitOutcome = evaluateBacktestExitSignals(
                pos,
                currentCandle.close,
                decisionTs,
                symCfg,
                exitCheck,
                liveParity ? effectiveScan : stepInterval,
                (tf) => this.parseIntervalToMs(tf),
              );
              if (exitOutcome.action === 'close') {
                closed = true;
                exitPrice = currentCandle.close;
                exitReason = exitOutcome.reason || `EXIT_SIGNAL: ${exitOutcome.firedSignals.join(', ')}`;
              } else if (exitOutcome.action === 'lock_sl' && exitOutcome.proposedSl !== undefined) {
                pos.current_sl = exitOutcome.proposedSl;
                exitEvents.exitSignalSlLocks++;
              }
            }

            // 5. Refresh live active risk (breakeven / Est. P&L risk release / force_risk_release)
            if (!closed) {
              pos.active_risk_usdt = computeBacktestActiveRisk(pos, symCfg, latestExitDetails);
              pos.risk_usdt = pos.active_risk_usdt;
            }

            if (closed) {
              exitPrice = adverseFill(exitPrice, pos.direction, false, slippagePct);
              const grossPnl = pos.direction === 'LONG'
                ? (exitPrice - pos.entry_price) * pos.qty
                : (pos.entry_price - exitPrice) * pos.qty;

              const entryFee = (pos.entry_price * pos.qty) * TAKER_FEE_RATE;
              const exitFee = (exitPrice * pos.qty) * TAKER_FEE_RATE;
              const realizedFee = entryFee + exitFee;
              totalFees += realizedFee;

              const netPnl = grossPnl - realizedFee + (pos.funding_pnl || 0);
              balance += grossPnl - realizedFee;
              lastExitBySymbol.set(symbol, { time: decisionTs, reason: exitReason });
              if (liveParity) {
                const history = replayClosedBySymbol.get(symbol) || [];
                history.push({ entry_ts: pos.entry_ts, exit_ts: decisionTs, exit_reason: exitReason, pnl: netPnl, is_knife: pos.is_knife });
                replayClosedBySymbol.set(symbol, history);
              }

              const pnlPct = (netPnl / (pos.entry_price * pos.qty)) * 100;
              const slDist = Math.abs(pos.entry_price - pos.initial_sl);
              const rr = slDist > 0 && pos.initial_risk_usdt > 0 ? roundTo(netPnl / pos.initial_risk_usdt, 2) : 0;

              // Handle switch revert on trade closure
              if (symCfg.tp_mode === 'exp_rr_seq_switch' && tradesContributingToSwitch.has(pos.id)) {
                tradesContributingToSwitch.delete(pos.id);
                if (activeSwitchHits > 0) activeSwitchHits--;
              }

              const candleSlice = includeTradeCandles
                ? this.sampleTradeCandles(
                    candles,
                    Math.max(0, (pos.entry_index ?? i) - 12),
                    Math.min(candles.length, i + 6),
                    60,
                  )
                : undefined;

              if (exitReason === 'STOP_LOSS') exitEvents.slHits++;
              else if (exitReason === 'STOP_LOSS_BREAKEVEN') exitEvents.slBreakevenHits++;
              else if (exitReason === 'TAKE_PROFIT') exitEvents.tpHits++;
              else if (exitReason.startsWith('TIME_STOP_MFE')) exitEvents.timeStopHits++;
              else if (exitReason.startsWith('EXIT_SIGNAL')) exitEvents.exitSignalCloses++;

              closedTrades.push({
                id: pos.id,
                symbol,
                strategy_label: symCfg.strategy_label || 'Momentum Strategy',
                direction: pos.direction,
                entry_price: pos.entry_price,
                exit_price: exitPrice,
                initial_sl: pos.initial_sl,
                final_sl: pos.current_sl,
                tp_price: pos.tp_price,
                entry_ts: pos.entry_ts,
                exit_ts: decisionTs,
                holding_duration_ms: decisionTs - pos.entry_ts,
                qty: pos.qty,
                pnl: roundTo(netPnl, 2),
                pnl_pct: roundTo(pnlPct, 2),
                realized_fee: roundTo(realizedFee, 4),
                ...(liveParity ? { funding_pnl: roundTo(pos.funding_pnl || 0, 6), funding_fee: roundTo(-(pos.funding_pnl || 0), 6) } : {}),
                rr,
                peak_rr: roundTo(pos.peak_rr, 2),
                initial_risk_usdt: roundTo(pos.initial_risk_usdt, 2),
                exit_reason: exitReason,
                is_knife: pos.is_knife || false,
                risk_scaling_mode: pos.risk_scaling_mode,
                risk_multiplier: pos.risk_multiplier,
                risk_step: pos.risk_step,
                regime_state: pos.regime_state,
                martingale_multiplier: pos.risk_multiplier && pos.risk_multiplier !== 1 ? pos.risk_multiplier : undefined,
                martingale_step: pos.risk_step || undefined,
                martingale_threshold_reset: pos.martingale_threshold_reset || undefined,
                candles: candleSlice,
              });

              if (includeTradeCandles && closedTrades.length > this.MAX_TRADES_WITH_CANDLES) {
                delete closedTrades[closedTrades.length - this.MAX_TRADES_WITH_CANDLES - 1].candles;
              }
              getAdaptiveTracker(symCfg).recordClosedTrade(netPnl, rr, pos.martingale_threshold_reset);
              activePositions.delete(symbol);
            }
          }

          // B. Evaluate Entry Signal if position slot available
          const inReplayWindow =
            currentTs >= entryStartTs &&
            (windowEndTs === null || currentTs <= windowEndTs);

          let isScannerCandidate = true;
          let scanMomPct = 0;
          let signedScanMomPct: number | null = null;

          if (inReplayWindow && (useGlobalScanner || liveParity) && !activePositions.has(symbol)) {
            // Compute historical signed momentum in O(1) directly from cursor/forming state without slicing
            const lookback = Math.max(symCfg.scan_lookback || 3, 1);
            const scanThreshold = symCfg.scan_pct_threshold ?? 2.0;
            if (scanThreshold > 0 || liveParity) {
              const signedMom = liveParity && effectiveScan !== stepInterval && !symbolExtraTfMap.get(symbol)?.has(effectiveScan)
                ? null : computeSignedScanMomentumPct(
                candles,
                i,
                stepInterval,
                effectiveScan,
                lookback,
                symbolExtraTfMap.get(symbol),
              );
              if (signedMom !== null) {
                signedScanMomPct = signedMom;
                scanMomPct = Math.abs(signedMom);
                const explicit = !useGlobalScanner || Boolean(symCfg.symbols?.includes(symbol)) || singleSymbolMap.has(symbol);
                isScannerCandidate = liveParity && (explicit || symCfg.watchlist_size === 1) ? true : scanMomPct >= scanThreshold;
              } else if (liveParity) isScannerCandidate = false;
            }
          }

          // Check global SL guard limit (total_sl_guard_usdt) & max_total_risk_pct against live active risk
          let activeTotalSlRisk = 0;
          for (const openPos of activePositions.values()) {
            activeTotalSlRisk += openPos.active_risk_usdt ?? openPos.risk_usdt ?? 0;
          }
          const totalSlGuardBreached = (symCfg.total_sl_guard_usdt && symCfg.total_sl_guard_usdt > 0)
            ? activeTotalSlRisk >= symCfg.total_sl_guard_usdt
            : false;

          const adaptiveDecision = getAdaptiveTracker(symCfg).getNextDecision();
          const riskPct = adaptiveDecision.effectiveRiskPct;
          const prospectiveRiskUsdt = Math.max(0, balance * (riskPct / 100));
          const maxTotalRiskPct = adaptiveDecision.effectiveMaxTotalRiskPct;
          const totalRiskCeilingBreached = maxTotalRiskPct > 0 && balance > 0
            ? ((activeTotalSlRisk + prospectiveRiskUsdt) / balance) * 100 > maxTotalRiskPct + 0.0001
            : false;

          const effectiveMaxOpenTrades = computeEffectiveMaxOpenTrades(activePositions.values(), symCfg);
          const inTradingWindow = isTimestampInTradingWindows(decisionTs, symCfg.trading_windows);
          const frequencyBlocked = isEntryBlockedByFrequencyCaps(entryTimestamps, decisionTs, symCfg);

          const hasOpenOnSymbol = activePositions.has(symbol);
          if (inReplayWindow && !hasOpenOnSymbol) {
            entryFunnel.barsEvaluated++;
          }

          if (
            inReplayWindow &&
            inTradingWindow &&
            !frequencyBlocked &&
            isScannerCandidate &&
            !totalSlGuardBreached &&
            !totalRiskCeilingBreached &&
            !hasOpenOnSymbol &&
            activePositions.size < effectiveMaxOpenTrades
          ) {
            // Check per-symbol multi-TF anti-whipsaw cooldown and min_trade_interval_min
            const lastExit = lastExitBySymbol.get(symbol);
            const cooldownMs = liveParity ? 0 : computeAntiWhipsawCooldownMs(
              lastExit,
              symCfg,
              scanIntervalMs,
              (tf) => this.parseIntervalToMs(tf),
            );
            if (liveParity || !lastExit || currentTs >= lastExit.time + cooldownMs) {
              const alignedTfMap = getAlignedTfMap(symbol);
              const alignedScanCandles = alignedTfMap?.get(effectiveScan);
              const scanSliceForAfterOpp = alignedScanCandles
                ? alignedScanCandles
                : candles.slice(Math.max(0, i - 3), i + 1);

              const trySideEntry = (side: 'LONG' | 'SHORT'): boolean => {
                // Use the same production knife signal on historical-only candles.
                const knifeLookback = Math.max(3, Number(symCfg.signal_params?.knife_lookback || 3), Number(symCfg.signal_params?.knife_catch_knife_lookback || 3));
                const knifeCandles = alignedScanCandles ?? (effectiveScan === stepInterval
                  ? candles.slice(Math.max(0, i - knifeLookback - 1), i + 1) : []);
                const proactive = liveParity && knifeCandles.length >= 3
                  ? this.signalEngine.knifeCatchSignal(`__bt__:${symbol}`, symCfg, effectiveScan, side, 'entry', knifeCandles, true)
                  : false;
                const proactiveKnife = typeof proactive === 'boolean' ? proactive : proactive.fired;
                if (liveParity && isLiveReplayCooldownBlocked(replayClosedBySymbol.get(symbol) || [], symCfg, decisionTs,
                  proactiveKnife, tf => this.parseIntervalToMs(tf))) {
                  entryFunnel.cooldownBlocked++;
                  recentRejections.push({ ts: decisionTs, symbol, direction: side, gate: 'cooldown', reason: 'Live candle / minimum interval cooldown' });
                  return false;
                }
                if (!passesAfterOpportunityTiming(scanSliceForAfterOpp, side, symCfg)) {
                  entryFunnel.afterOpportunityBlocked++;
                  recentRejections.push({
                    ts: currentTs,
                    symbol,
                    direction: side,
                    gate: 'after_opportunity',
                    reason: 'After-opportunity timing',
                  });
                  return false;
                }
                const check = this.evaluateSignalOnSlice(
                  symbol,
                  symCfg,
                  effectiveScan,
                  side,
                  'entry',
                  candles,
                  i,
                  symWarmup,
                  alignedTfMap,
                  undefined,
                  symbolMinWindowMap.get(symbol),
                );
                if (!check.allFired) {
                  entryFunnel.signalBlocked++;
                  recentSignalMisses.push({
                    ts: currentTs,
                    symbol,
                    direction: side,
                    gate: 'signal',
                    reason: 'Entry signals not met',
                  });
                  return false;
                }

                // Ensure all open positions have materialized TF maps when correlation guard is enabled
                if (symCfg.mtf_corr_risk_guard_enabled && activePositions.size > 0) {
                  for (const openSym of activePositions.keys()) {
                    if (openSym && openSym !== symbol) {
                      getAlignedTfMap(openSym);
                    }
                  }
                }

                // MTF 15m/1h/4h Entry Sync Guard + Open-Position Correlation Overlap Guard
                const mtfOutcome = evaluateBacktestMtfGuards(
                  symbol,
                  side,
                  currentCandle.close,
                  symCfg,
                  alignedTfMap,
                  latestSymbolAlignedMaps,
                  activePositions,
                );
                if (!mtfOutcome.allowed) {
                  if (mtfOutcome.reason === 'mtf_corr_guard') {
                    entryFunnel.mtfCorrBlocked++;
                    recentRejections.push({
                      ts: currentTs,
                      symbol,
                      direction: side,
                      gate: 'mtf_corr',
                      reason: 'MTF correlation guard',
                    });
                  } else {
                    entryFunnel.mtfSyncBlocked++;
                    recentRejections.push({
                      ts: currentTs,
                      symbol,
                      direction: side,
                      gate: 'mtf_sync',
                      reason: 'MTF sync guard',
                      detail: mtfOutcome.syncScore != null ? `score ${Math.round(mtfOutcome.syncScore)}` : undefined,
                    });
                  }
                  return false;
                }

                // Weighted 100-Point Signal Score Entry Gate
                if ((symCfg as any).signal_scoring_enabled === true) {
                  const minScore = Number((symCfg as any).signal_min_entry_score ?? 65);
                  const scoreRes = computeWeightedSignalScore({
                    details: check.details,
                    direction: side,
                    pctMove: scanMomPct,
                    scanPctThreshold: symCfg.scan_pct_threshold,
                    mtfSyncScore: mtfOutcome.syncScore ?? undefined,
                    minScore,
                    weights: (symCfg as any).signal_score_weights,
                  });
                  if (!scoreRes.passed) {
                    entryFunnel.signalScoreBlocked++;
                    recentRejections.push({
                      ts: currentTs,
                      symbol,
                      direction: side,
                      gate: 'signal_score',
                      reason: 'Weighted signal score',
                      detail: `${Math.round(scoreRes.total)} < ${minScore}`,
                    });
                    return false;
                  }
                }

                // Guard against opening zombie positions if account equity is depleted
                let openUnrealizedNow = 0;
                for (const [openSym, openPos] of activePositions) {
                  const markPx = lastCloseBySymbol.get(openSym) ?? openPos.entry_price;
                  openUnrealizedNow += openPos.direction === 'LONG'
                    ? (markPx - openPos.entry_price) * openPos.qty
                    : (openPos.entry_price - markPx) * openPos.qty;
                }
                if (balance + openUnrealizedNow <= 0) {
                  entryFunnel.equityDepletedBlocked++;
                  recentRejections.push({
                    ts: currentTs,
                    symbol,
                    direction: side,
                    gate: 'equity_depleted',
                    reason: 'Equity depleted',
                    detail: `$${roundTo(balance + openUnrealizedNow, 2)}`,
                  });
                  return false;
                }

                const opened = this.openSimulatedPosition(
                  side,
                  symbol,
                  currentCandle,
                  decisionTs,
                  balance,
                  symCfg,
                  activePositions,
                  activeSwitchHits,
                  check.details,
                  candles,
                  i,
                  alignedTfMap,
                  symCfg.scan_interval || scanInterval,
                  adaptiveDecision,
                  stepInterval,
                  (rejectReason, detail) => {
                    if (rejectReason === 'sl_bounds') {
                      entryFunnel.slBoundsBlocked++;
                      recentRejections.push({
                        ts: currentTs,
                        symbol,
                        direction: side,
                        gate: 'sl_bounds',
                        reason: 'SL min/max bounds',
                        ...(detail ? { detail } : {}),
                      });
                    } else if (rejectReason === 'fee_drag') {
                      entryFunnel.feeDragBlocked++;
                      recentRejections.push({
                        ts: currentTs,
                        symbol,
                        direction: side,
                        gate: 'fee_drag',
                        reason: 'Fee drag gate',
                        ...(detail ? { detail } : {}),
                      });
                    } else {
                      entryFunnel.sizingBlocked++;
                      recentRejections.push({
                        ts: currentTs,
                        symbol,
                        direction: side,
                        gate: 'sizing',
                        reason: 'Position sizing',
                        ...(detail ? { detail } : {}),
                      });
                    }
                  },
                  liveParity ? { isKnife: proactiveKnife || !!check.firedSignals?.includes('knife_catch'),
                    slippagePct } : undefined,
                );
                if (opened) {
                  entryFunnel.entriesOpened++;
                  entryTimestamps.push(decisionTs);
                }
                return opened;
              };

              // Evaluate only sides permitted by entry_side AND live-parity scanner momentum direction
              const explicit = !useGlobalScanner || Boolean(symCfg.symbols?.includes(symbol)) || singleSymbolMap.has(symbol);
              const candidateSides = liveParity
                ? resolveLiveReplayEntrySides(symCfg, explicit, signedScanMomPct)
                : resolveBacktestAllowedEntrySides(symCfg, useGlobalScanner, signedScanMomPct);
              for (const candidateSide of candidateSides) {
                if (!activePositions.has(symbol) && trySideEntry(candidateSide)) {
                  break;
                }
              }
            } else {
              entryFunnel.cooldownBlocked++;
              recentRejections.push({
                ts: currentTs,
                symbol,
                gate: 'cooldown',
                reason: 'Anti-whipsaw cooldown',
                detail: `${Math.max(1, Math.ceil((lastExit.time + cooldownMs - currentTs) / 60000))}m left`,
              });
            }
          } else if (inReplayWindow && !hasOpenOnSymbol) {
            if (!isScannerCandidate) {
              entryFunnel.scannerBlocked++;
            } else if (!inTradingWindow) {
              entryFunnel.tradingWindowBlocked++;
              recentRejections.push({
                ts: currentTs,
                symbol,
                gate: 'trading_window',
                reason: 'Trading hours window',
              });
            } else if (frequencyBlocked) {
              entryFunnel.frequencyCapBlocked++;
              recentRejections.push({
                ts: currentTs,
                symbol,
                gate: 'frequency_cap',
                reason: 'Frequency cap',
              });
            } else if (totalSlGuardBreached) {
              entryFunnel.totalSlGuardBlocked++;
              recentRejections.push({
                ts: currentTs,
                symbol,
                gate: 'total_sl_guard',
                reason: 'Total SL guard USDT',
                detail: `$${roundTo(activeTotalSlRisk, 2)} >= $${symCfg.total_sl_guard_usdt}`,
              });
            } else if (totalRiskCeilingBreached) {
              entryFunnel.totalRiskCeilingBlocked++;
              const totalPct = balance > 0 ? ((activeTotalSlRisk + prospectiveRiskUsdt) / balance) * 100 : 0;
              recentRejections.push({
                ts: currentTs,
                symbol,
                gate: 'total_risk_ceiling',
                reason: 'Max total risk % cap',
                detail: `${totalPct.toFixed(2)}% > ${maxTotalRiskPct}%`,
              });
            } else if (activePositions.size >= effectiveMaxOpenTrades) {
              entryFunnel.maxOpenTradesBlocked++;
              recentRejections.push({
                ts: currentTs,
                symbol,
                gate: 'max_open_trades',
                reason: 'Max open trades cap',
                detail: `${activePositions.size}/${effectiveMaxOpenTrades} open`,
              });
            }
          }
        }

        // Equity tracking after timestamp processing: mark-to-market ALL open positions using latest known close
        // (prevents missing-bar gaps on one symbol from artificially dropping unrealized PnL to $0)
        for (const [openSym, openPos] of activePositions) {
          const markPrice = lastCloseBySymbol.get(openSym) ?? openPos.entry_price;
          const unPnl = openPos.direction === 'LONG'
            ? (markPrice - openPos.entry_price) * openPos.qty
            : (openPos.entry_price - markPrice) * openPos.qty;
          unrealizedPnlTotal += unPnl - (liveParity ? openPos.entry_price * openPos.qty * TAKER_FEE_RATE : 0);
        }
        const currentEquity = balance + unrealizedPnlTotal;
        if (currentEquity > peakBalance) peakBalance = currentEquity;
        const drawdown = Math.max(0, peakBalance - currentEquity);
        const drawdownPct = peakBalance > 0 ? (drawdown / peakBalance) * 100 : 0;

        if (drawdown > maxDrawdown) maxDrawdown = drawdown;
        if (drawdownPct > maxDrawdownPct) maxDrawdownPct = drawdownPct;

        // Sample equity curve every N steps to optimize bandwidth
        const sampleEvery = Math.max(1, Math.floor(timelineTimestamps.length / 100));
        if (tIdx % sampleEvery === 0 || tIdx === timelineTimestamps.length - 1) {
          equityCurve.push({
            timestamp: liveParity ? currentTs + intervalMs - 1 : currentTs,
            balance: roundTo(balance, 2),
            equity: roundTo(currentEquity, 2),
            drawdown: roundTo(drawdown, 2),
            drawdownPct: roundTo(drawdownPct, 2),
          });
        }

        // Cooperative event-loop yield & throttled progress emission (prevents event-loop starvation during long runs)
        const barsProcessed = tIdx + 1;
        if ((barsProcessed & 31) === 0 || tIdx === timelineTimestamps.length - 1) {
          checkAborted();
          if ((barsProcessed & 127) === 0) this.assertReplayMemoryHeadroom();
          const now = Date.now();
          if (onProgress && (now - lastProgressEmitMs >= 150 || tIdx === timelineTimestamps.length - 1)) {
            const simFrac = barsProcessed / totalSimBars;
            const simElapsed = Math.max(1, now - simStartMs);
            const etaMs = simFrac > 0.03 && simFrac < 1 ? Math.round((simElapsed / simFrac) * (1 - simFrac)) : null;
            emitProgress({
              phase: 'simulating',
              pct: Math.min(97, 36 + Math.round(simFrac * 61)),
              interval: stepInterval,
              message: `Replaying ${barsProcessed.toLocaleString()}/${totalSimBars.toLocaleString()} candles · ${closedTrades.length} closed${activePositions.size > 0 ? `, ${activePositions.size} open` : ''}`,
              symbolsDone: activeSymbolsCount,
              symbolsTotal: symbols.length,
              barsProcessed,
              barsTotal: totalSimBars,
              tradesClosed: closedTrades.length,
              openPositions: activePositions.size,
              runningPnl: roundTo(currentEquity - startingBalance, 2),
              elapsedMs: now - startMs,
              etaMs,
            }, tIdx === timelineTimestamps.length - 1);
          }
          if (now - lastYieldMs >= 25) {
            lastYieldMs = now;
            await new Promise<void>((resolve) => setImmediate(resolve));
            checkAborted();
          }
        }
      }
    } finally {
      // Purge backtest-namespaced indicator caches so live/paper sessions stay completely isolated
      if (typeof (this.signalEngine as any).clearBacktestCaches === 'function') {
        (this.signalEngine as any).clearBacktestCaches();
      }
    }

    // Force close any remaining open positions at the end of simulation
    let forceClosedTradesCount = 0;
    let forceClosedPnlSum = 0;
    let lastForceCloseTs = timelineTimestamps.length > 0 ? timelineTimestamps[timelineTimestamps.length - 1] : Date.now();
    for (const [symbol, pos] of activePositions) {
      const candles = symbolCandlesMap.get(symbol)!;
      const symCfg = symbolConfigMap.get(symbol) || config;
      const lastCandle = candles[candles.length - 1];
      if (lastCandle.time > lastForceCloseTs) lastForceCloseTs = lastCandle.time;
      const exitPrice = adverseFill(lastCandle.close, pos.direction, false, slippagePct);
      const exitTs = liveParity ? lastCandle.time + intervalMs - 1 : lastCandle.time;
      if (exitTs > lastForceCloseTs) lastForceCloseTs = exitTs;
      const grossPnl = pos.direction === 'LONG'
        ? (exitPrice - pos.entry_price) * pos.qty
        : (pos.entry_price - exitPrice) * pos.qty;

      const entryFee = (pos.entry_price * pos.qty) * TAKER_FEE_RATE;
      const exitFee = (exitPrice * pos.qty) * TAKER_FEE_RATE;
      const realizedFee = entryFee + exitFee;
      totalFees += realizedFee;

      const netPnl = grossPnl - realizedFee + (pos.funding_pnl || 0);
      balance += grossPnl - realizedFee;
      forceClosedTradesCount++;
      forceClosedPnlSum += netPnl;

      const pnlPct = (netPnl / (pos.entry_price * pos.qty)) * 100;
      const slDist = Math.abs(pos.entry_price - pos.initial_sl);
      const rr = slDist > 0 && pos.initial_risk_usdt > 0 ? roundTo(netPnl / pos.initial_risk_usdt, 2) : 0;

      const candleSlice = includeTradeCandles
        ? this.sampleTradeCandles(
            candles,
            Math.max(0, (pos.entry_index ?? (candles.length - 1)) - 12),
            candles.length,
            60,
          )
        : undefined;

      exitEvents.forceCloses++;
      closedTrades.push({
        id: pos.id,
        symbol,
        strategy_label: symCfg.strategy_label || 'Momentum Strategy',
        direction: pos.direction,
        entry_price: pos.entry_price,
        exit_price: exitPrice,
        initial_sl: pos.initial_sl,
        final_sl: pos.current_sl,
        tp_price: pos.tp_price,
        entry_ts: pos.entry_ts,
        exit_ts: exitTs,
        holding_duration_ms: exitTs - pos.entry_ts,
        qty: pos.qty,
        pnl: roundTo(netPnl, 2),
        pnl_pct: roundTo(pnlPct, 2),
        realized_fee: roundTo(realizedFee, 4),
        ...(liveParity ? { funding_pnl: roundTo(pos.funding_pnl || 0, 6), funding_fee: roundTo(-(pos.funding_pnl || 0), 6) } : {}),
        rr,
        peak_rr: roundTo(pos.peak_rr, 2),
        initial_risk_usdt: roundTo(pos.initial_risk_usdt, 2),
        exit_reason: 'BACKTEST_END_FORCE_CLOSE',
        is_knife: pos.is_knife || false,
        risk_scaling_mode: pos.risk_scaling_mode,
        risk_multiplier: pos.risk_multiplier,
        risk_step: pos.risk_step,
        regime_state: pos.regime_state,
        martingale_multiplier: pos.risk_multiplier && pos.risk_multiplier !== 1 ? pos.risk_multiplier : undefined,
        martingale_step: pos.risk_step || undefined,
        martingale_threshold_reset: pos.martingale_threshold_reset || undefined,
        candles: candleSlice,
      });
    }

    // Reconcile final realized balance & drawdown onto equityCurve after force-closing remaining positions
    if (forceClosedTradesCount > 0) {
      if (balance > peakBalance) peakBalance = balance;
      const finalDrawdown = Math.max(0, peakBalance - balance);
      const finalDrawdownPct = peakBalance > 0 ? (finalDrawdown / peakBalance) * 100 : 0;
      if (finalDrawdown > maxDrawdown) maxDrawdown = finalDrawdown;
      if (finalDrawdownPct > maxDrawdownPct) maxDrawdownPct = finalDrawdownPct;

      const finalPoint: EquityCurvePoint = {
        timestamp: lastForceCloseTs,
        balance: roundTo(balance, 2),
        equity: roundTo(balance, 2),
        drawdown: roundTo(finalDrawdown, 2),
        drawdownPct: roundTo(finalDrawdownPct, 2),
      };
      if (equityCurve.length > 0 && equityCurve[equityCurve.length - 1].timestamp === lastForceCloseTs) {
        equityCurve[equityCurve.length - 1] = finalPoint;
      } else {
        equityCurve.push(finalPoint);
      }
    }

    emitProgress({
      phase: 'finalizing',
      pct: 99,
      interval: scanInterval,
      message: `Finalizing equity curve & metrics (${closedTrades.length} trades)…`,
      symbolsDone: activeSymbolsCount,
      symbolsTotal: symbols.length,
      barsProcessed: totalSimBars,
      barsTotal: totalSimBars,
      tradesClosed: closedTrades.length,
      openPositions: 0,
      runningPnl: roundTo(balance - startingBalance, 2),
      elapsedMs: Date.now() - startMs,
      etaMs: 0,
    }, true);

    // 5. Compute Summary Metrics
    // BOLT OPTIMIZATION: Single-pass loop fusion over closed trades for counts, gross totals, and returns.
    // Eliminates multiple intermediate .filter(), .map(), and .reduce() array allocations.
    // Cap attached per-trade candle slices on large multi-month runs to prevent oversized JSON payloads & proxy disconnects
    const totalTrades = closedTrades.length;
    if (includeTradeCandles && totalTrades > this.MAX_TRADES_WITH_CANDLES) {
      const stripCutoff = totalTrades - this.MAX_TRADES_WITH_CANDLES;
      for (let k = 0; k < stripCutoff; k++) {
        if (closedTrades[k].candles) {
          delete closedTrades[k].candles;
        }
      }
    }

    let wins = 0;
    let losses = 0;
    let grossWins = 0;
    let grossLosses = 0;
    let sumReturnPct = 0;

    for (let k = 0; k < totalTrades; k++) {
      const t = closedTrades[k];
      if (t.pnl > 0) {
        wins++;
        grossWins += t.pnl;
      } else {
        losses++;
        grossLosses += Math.abs(t.pnl);
      }
      sumReturnPct += t.pnl_pct;
    }

    const winRate = totalTrades > 0 ? roundTo((wins / totalTrades) * 100, 2) : 0;
    const totalPnl = roundTo(balance - startingBalance, 2);
    const pnlPct = roundTo((totalPnl / startingBalance) * 100, 2);

    const profitFactor = grossLosses > 0 ? roundTo(grossWins / grossLosses, 2) : grossWins > 0 ? 99.99 : 0;
    const avgWin = wins > 0 ? roundTo(grossWins / wins, 2) : 0;
    const avgLoss = losses > 0 ? roundTo(grossLosses / losses, 2) : 0;
    const avgTradePnl = totalTrades > 0 ? roundTo(totalPnl / totalTrades, 2) : 0;

    // Expectancy per trade: (Win Rate * Avg Win) - (Loss Rate * Avg Loss)
    const winRateFrac = wins / (totalTrades || 1);
    const lossRateFrac = losses / (totalTrades || 1);
    const expectancy = roundTo((winRateFrac * avgWin) - (lossRateFrac * avgLoss), 2);

    // Per-trade Sharpe ratio (meanReturn / stdDev) — matches AnalyticsService & HistoryView scale
    let sharpeRatio = 0;
    if (totalTrades > 1) {
      const meanReturn = sumReturnPct / totalTrades;
      let varianceSum = 0;
      for (let k = 0; k < totalTrades; k++) {
        const diff = closedTrades[k].pnl_pct - meanReturn;
        varianceSum += diff * diff;
      }
      const variance = varianceSum / (totalTrades - 1);
      const stdDev = Math.sqrt(variance);
      sharpeRatio = stdDev > 0 ? roundTo(meanReturn / stdDev, 2) : 0;
    }

    const executionTimeMs = Date.now() - startMs;

    // 6. Compute Per-Symbol Performance Breakdowns and Recommendations
    const symbolPerformanceMap = new Map<string, {
      trades: number;
      wins: number;
      losses: number;
      grossWins: number;
      grossLosses: number;
      totalPnl: number;
      forceClosedTrades: number;
      closedOnlyTrades: number;
      closedOnlyPnl: number;
    }>();

    // Initialize all candidate symbols to handle 0-trade symbols
    for (const sym of symbolCandlesMap.keys()) {
      symbolPerformanceMap.set(sym, {
        trades: 0,
        wins: 0,
        losses: 0,
        grossWins: 0,
        grossLosses: 0,
        totalPnl: 0,
        forceClosedTrades: 0,
        closedOnlyTrades: 0,
        closedOnlyPnl: 0,
      });
    }

    for (let k = 0; k < closedTrades.length; k++) {
      const t = closedTrades[k];
      let sp = symbolPerformanceMap.get(t.symbol);
      if (!sp) {
        sp = {
          trades: 0,
          wins: 0,
          losses: 0,
          grossWins: 0,
          grossLosses: 0,
          totalPnl: 0,
          forceClosedTrades: 0,
          closedOnlyTrades: 0,
          closedOnlyPnl: 0,
        };
        symbolPerformanceMap.set(t.symbol, sp);
      }

      sp.trades++;
      sp.totalPnl += t.pnl;
      if (t.exit_reason === 'BACKTEST_END_FORCE_CLOSE') {
        sp.forceClosedTrades++;
      } else {
        sp.closedOnlyTrades++;
        sp.closedOnlyPnl += t.pnl;
      }
      if (t.pnl > 0) {
        sp.wins++;
        sp.grossWins += t.pnl;
      } else {
        sp.losses++;
        sp.grossLosses += Math.abs(t.pnl);
      }
    }

    const symbolPerformance: BacktestSymbolPerformanceDto[] = [];
    for (const [sym, sp] of symbolPerformanceMap) {
      const symWinRate = sp.trades > 0 ? roundTo((sp.wins / sp.trades) * 100, 2) : 0;
      const symPF = sp.grossLosses > 0 ? roundTo(sp.grossWins / sp.grossLosses, 2) : sp.grossWins > 0 ? 99.99 : 0;
      const symPnl = roundTo(sp.totalPnl, 2);
      const symClosedOnlyPnl = roundTo(sp.closedOnlyPnl, 2);

      // Symbol recommendation heuristic: positive PnL, win rate >= 40%, at least 1 winning trade,
      // and realized (non-force-closed) trades are not masking a net loss via a single end-of-run liquidation.
      const maskedByForceClose = sp.forceClosedTrades > 0 && sp.closedOnlyTrades > 0 && symClosedOnlyPnl <= 0;
      const isRecommended = symPnl > 0 && symWinRate >= 40 && sp.wins >= 1 && !maskedByForceClose;

      symbolPerformance.push({
        symbol: sym,
        totalTrades: sp.trades,
        wins: sp.wins,
        losses: sp.losses,
        winRate: symWinRate,
        totalPnl: symPnl,
        profitFactor: symPF,
        isRecommended,
        forceClosedTrades: sp.forceClosedTrades,
        closedOnlyPnl: symClosedOnlyPnl,
      });
    }

    // Sort symbol performance by total PnL descending
    symbolPerformance.sort((a, b) => b.totalPnl - a.totalPnl);

    const forceClosedPnl = roundTo(forceClosedPnlSum, 2);
    const closedOnlyPnl = roundTo(totalPnl - forceClosedPnl, 2);

    const symbolCoverage: BacktestSymbolCoverageDto[] = [];
    for (const [sym, candles] of symbolCandlesMap) {
      const warmup = symbolWarmupMap.get(sym) || 0;
      const extraMap = symbolExtraTfMap.get(sym);
      let extraTimeframes: Record<string, number> | undefined;
      if (extraMap && extraMap.size > 0) {
        extraTimeframes = {};
        for (const [tf, st] of extraMap) {
          extraTimeframes[tf] = st.candles.length;
        }
      }
      symbolCoverage.push({
        symbol: sym,
        candles: candles.length,
        warmup,
        simBars: Math.max(0, candles.length - warmup),
        firstTs: candles.length > 0 ? candles[0].time : 0,
        lastTs: candles.length > 0 ? candles[candles.length - 1].time : 0,
        ...(extraTimeframes ? { extraTimeframes } : {}),
      });
    }

    const diagnostics: BacktestDiagnosticsDto = {
      schemaVersion: 'bt_diag_v1',
      scanInterval,
      stepInterval,
      useGlobalScanner,
      takerFeeRatePerSide: TAKER_FEE_RATE,
      fundingModeled: liveParity,
      slippageModeledPct: slippagePct,
      liveParity,
      ...(liveParity ? {
        fundingEvents, totalFundingPnl: roundTo(totalFundingPnl, 6),
        replayLimitations: [
          'Historical bar-close replay, not websocket ticks; stop first when both stop and target are touched. Check the reported symbol coverage for the actual tested dates.',
          'Funding uses recorded mark prices; intra-bar ordering is approximated.',
          'Fixed symbol cohort; historical watchlist ranking, order-book spread, fill latency, margin/liquidation, exchange quantity filters and account-wide competing positions are not reconstructed.',
        ],
      } : {}),
      requestedSymbols: [...symbols],
      loadedSymbols: Array.from(symbolCandlesMap.keys()),
      skippedSymbols,
      requiredTimeframes: Array.from(requiredTimeframesSet),
      timeline: {
        bars: timelineTimestamps.length,
        startTs: timelineTimestamps.length > 0 ? timelineTimestamps[0] : null,
        endTs: timelineTimestamps.length > 0 ? timelineTimestamps[timelineTimestamps.length - 1] : null,
      },
      symbolCoverage,
      entryFunnel,
      exitEvents,
      rejectionsCappedAt: MAX_RECENT_REJECTIONS,
      recentRejections: recentRejections.toNewestFirstArray(),
      recentSignalMisses: recentSignalMisses.toNewestFirstArray(),
    };

    return {
      totalTrades,
      wins,
      losses,
      winRate,
      totalPnl,
      pnlPct,
      profitFactor,
      maxDrawdown: roundTo(maxDrawdown, 2),
      maxDrawdownPct: roundTo(maxDrawdownPct, 2),
      sharpeRatio,
      expectancy,
      avgTradePnl,
      avgWin,
      avgLoss,
      startingBalance,
      endingBalance: roundTo(balance, 2),
      totalFees: roundTo(totalFees, 2),
      executionTimeMs,
      forceClosedTradesCount,
      forceClosedPnl,
      closedOnlyPnl,
      config,
      equityCurve,
      symbolPerformance,
      trades: closedTrades,
      diagnostics,
    };
  }

  private collectRequiredIntervals(config: SessionConfig, baseInterval: string): Set<string> {
    const intervals = new Set<string>([baseInterval]);
    const params: any = config.signal_params || {};
    const addIfValid = (tf?: string) => {
      if (tf && tf !== 'default' && BacktestService.VALID_INTERVAL_RE.test(tf)) {
        intervals.add(tf);
      }
    };
    addIfValid(config.scan_interval);

    const allSignals = [
      ...(config.enabled_signals || []),
      ...(config.exit_signals || []),
    ];

    for (const sig of allSignals) {
      const baseType = sig.replace(/_\d+$/, '');
      addIfValid(config.signal_timeframes?.[sig]);
      addIfValid(config.signal_timeframes?.[baseType]);

      if (baseType === 'htf_breakout' || baseType === 'prev_day_breakout') {
        addIfValid(params.htf_breakout_ref_timeframe || config.htf_breakout_ref_timeframe || '1d');
        addIfValid(params.htf_breakout_trigger_timeframe || config.htf_breakout_trigger_timeframe || '1h');
      }
    }

    if (config.sl_type === 'lookback_low/high' || config.sl_type === 'atr_swing') {
      addIfValid(config.sl_lookback_timeframe);
    }

    if (config.trigger_candle_exit_enabled) {
      addIfValid(config.trigger_candle_exit_timeframe);
    }

    if (config.mtf_sync_entry_guard_enabled || config.mtf_corr_risk_guard_enabled) {
      for (const mtf of MTF_INTERVALS) {
        addIfValid(mtf);
      }
    }

    return intervals;
  }

  private getWarmupForInterval(config: SessionConfig, targetInterval: string, isBaseInterval: boolean): number {
    let warmup = 0;
    if (typeof (this.signalEngine as any).getRequiredWarmupForInterval === 'function') {
      const entryW = this.signalEngine.getRequiredWarmupForInterval(config, targetInterval, 'entry');
      const exitW = this.signalEngine.getRequiredWarmupForInterval(config, targetInterval, 'exit');
      warmup = Math.max(entryW, exitW);
    } else if (isBaseInterval) {
      warmup = this.signalEngine.getRequiredWarmup(config);
    }

    if (config.sl_type === 'lookback_low/high' || config.sl_type === 'atr_swing') {
      const slTf = (!config.sl_lookback_timeframe || config.sl_lookback_timeframe === 'default')
        ? (config.scan_interval || '5m')
        : config.sl_lookback_timeframe;
      if (slTf === targetInterval) {
        const atrReq = config.sl_type === 'atr_swing' ? (Number(config.sl_atr_period ?? 14) + 2) : 0;
        warmup = Math.max(warmup, (config.sl_lookback_period ?? 5) + 2, atrReq);
      }
    }

    if (isBaseInterval && warmup === 0) {
      warmup = Math.max(1, config.scan_lookback || 3);
    }

    return warmup;
  }

  private advanceExtraTimeframeCursors(
    baseIntervalMs: number,
    currentCandle: Candle,
    extraTfStates: Map<string, ExtraTimeframeState>,
  ): void {
    advanceExtraTimeframeCursors(baseIntervalMs, currentCandle, extraTfStates);
  }

  private materializeTimeAlignedMap(
    baseInterval: string,
    baseCandles: ReplayCandleHistory,
    currentIndex: number,
    baseWarmup: number,
    extraTfStates: Map<string, ExtraTimeframeState>,
    baseMinWindowBars?: number,
  ): Map<string, Candle[]> {
    return materializeTimeAlignedMap(baseInterval, baseCandles, currentIndex, baseWarmup, extraTfStates, baseMinWindowBars);
  }

  private computeScanMomentumPct(
    candles: ReplayCandleHistory,
    currentIndex: number,
    stepInterval: string,
    scanInterval: string,
    lookback: number,
    extraTfStates?: Map<string, ExtraTimeframeState>,
  ): number | null {
    return computeScanMomentumPct(candles, currentIndex, stepInterval, scanInterval, lookback, extraTfStates);
  }

  /**
   * BOLT OPTIMIZATION: Bounded Historical Window Slicing for Backtest Simulation.
   * Instead of slicing the full historical array from index 0 on every simulation step (which allocates
   * O(N) array copies up to 4,000 candles per tick), computes a bounded slice window ending at `currentIndex`
   * with size `Math.max(requiredWarmup * 2, 200, minWindowBars)`.
   * Uses a `__bt__:` symbol prefix so SignalEngine indicator caches never collide with live/paper state.
   */
  private evaluateSignalOnSlice(
    symbol: string,
    config: SessionConfig,
    interval: string,
    side: 'LONG' | 'SHORT',
    purpose: 'entry' | 'exit',
    candles: ReplayCandleHistory,
    currentIndex: number,
    requiredWarmup: number,
    alignedTfMap?: Map<string, Candle[]>,
    trade?: SimulatedPosition,
    minWindowBars?: number,
  ) {
    const btSymbol = `__bt__:${symbol}`;
    if (alignedTfMap && alignedTfMap.size > 0) {
      const baseSlice = alignedTfMap.get(interval);
      return this.signalEngine.checkEntry(btSymbol, config, interval, side, purpose, false, baseSlice, trade, alignedTfMap);
    }
    const maxWindow = Math.max(requiredWarmup * 2, 200, minWindowBars ?? 0);
    const sliceStart = Math.max(0, currentIndex + 1 - maxWindow);
    const candleSlice = candles.slice(sliceStart, currentIndex + 1);
    return this.signalEngine.checkEntry(btSymbol, config, interval, side, purpose, false, candleSlice, trade);
  }

  private sampleTradeCandles(candles: ReplayCandleHistory, start: number, end: number, maxBars = 60): Candle[] {
    const s = Math.max(0, start);
    const e = Math.min(candles.length, end);
    const len = e - s;
    if (len <= maxBars) return candles.slice(s, e);
    const step = (len - 1) / (maxBars - 1);
    const sampled = new Array<Candle>(maxBars);
    for (let idx = 0; idx < maxBars; idx++) {
      sampled[idx] = candles[s + Math.round(idx * step)];
    }
    return sampled;
  }

  private openSimulatedPosition(
    direction: 'LONG' | 'SHORT',
    symbol: string,
    currentCandle: Candle,
    entryTs: number,
    balance: number,
    config: SessionConfig,
    activePositions: Map<string, SimulatedPosition>,
    activeSwitchHits: number,
    details?: any,
    candles?: ReplayCandleHistory,
    currentIndex?: number,
    alignedTfMap?: Map<string, Candle[]>,
    scanInterval?: string,
    adaptiveDecision?: AdaptiveRiskDecision,
    baseStepInterval?: string,
    onRejectReason?: (reason: 'sl_bounds' | 'fee_drag' | 'invalid_sizing', detail?: string) => void,
    replay?: { isKnife: boolean; slippagePct: number },
  ): boolean {
    const entryPrice = adverseFill(currentCandle.close, direction, true, replay?.slippagePct ?? 0);
    if (!entryPrice || entryPrice <= 0) {
      onRejectReason?.('invalid_sizing', 'invalid entry price');
      return false;
    }

    // Match RiskEngine.computeSl default fallback (0.8%)
    let slDistPct = config.sl_distance_pct ?? 0.8;

    // Handle Switch Hit Overrides for SL Distance in backtest simulation
    if (config.tp_mode === 'exp_rr_seq_switch' && config.switched_sl_distance_pct && config.peak_rr_switch_threshold) {
      if (activeSwitchHits >= (config.peak_rr_switch_count || 1)) {
        slDistPct = config.switched_sl_distance_pct;
      }
    }

    let initialSl = direction === 'LONG'
      ? entryPrice * (1 - slDistPct / 100)
      : entryPrice * (1 + slDistPct / 100);

    const isStructuralSl = config.sl_type === 'lookback_low/high'
      || config.sl_type === 'engulfing_boundary'
      || config.sl_type === 'streak_extreme'
      || config.sl_type === 'supertrend';
    const slOobAction = config.sl_out_of_bounds_action || 'clamp';
    const effectiveScanTf = scanInterval || config.scan_interval || '5m';
    const candlesTf = baseStepInterval || effectiveScanTf;
    let structuralSlResolved = false;

    // Calculate SL strictly according to selected sl_type
    if (config.sl_type === 'lookback_low/high') {
      const rawPeriod = config.sl_lookback_period ?? 5;
      const slTf = (!config.sl_lookback_timeframe || config.sl_lookback_timeframe === 'default')
        ? effectiveScanTf
        : config.sl_lookback_timeframe;

      const slCandles = slTf === candlesTf
        ? candles
        : (alignedTfMap && alignedTfMap.get(slTf));
      const requiredBars = rawPeriod === 0 ? 1 : rawPeriod + 1;
      const availableLen = slCandles
        ? (slCandles === candles && currentIndex !== undefined ? currentIndex + 1 : slCandles.length)
        : 0;

      if (!slCandles || availableLen < requiredBars) {
        if (slOobAction === 'reject') {
          onRejectReason?.('sl_bounds', `lookback needs ${requiredBars} bars (${slTf})`);
          return false;
        }
      } else {
        // Align exactly with KlineStoreService.getLookbackExtremes:
        // completed candles are [endCompletedIdx - rawPeriod .. endCompletedIdx - 1]; forming candle at endCompletedIdx is included only when sl_include_forming_candle is true.
        const endCompletedIdx = (slCandles === candles && currentIndex !== undefined)
          ? currentIndex
          : slCandles.length - 1;

        let extreme: number;
        if (rawPeriod === 0) {
          extreme = direction === 'LONG' ? slCandles[endCompletedIdx].low : slCandles[endCompletedIdx].high;
        } else {
          extreme = direction === 'LONG' ? Infinity : -Infinity;
          const startIdx = Math.max(0, endCompletedIdx - rawPeriod);
          const lastIdx = config.sl_include_forming_candle ? endCompletedIdx : Math.max(0, endCompletedIdx - 1);
          for (let idx = startIdx; idx <= lastIdx; idx++) {
            if (direction === 'LONG') {
              if (slCandles[idx].low < extreme) extreme = slCandles[idx].low;
            } else {
              if (slCandles[idx].high > extreme) extreme = slCandles[idx].high;
            }
          }
        }
        if (extreme > 0 && Number.isFinite(extreme)) {
          initialSl = extreme;
          structuralSlResolved = true;
        }
      }
    } else if (config.sl_type === 'engulfing_boundary' || config.sl_type === 'streak_extreme') {
      const mode = config.engulfing_mode || 'range';
      const useBody = mode === 'body' || mode === 'close_body';
      let boundary: number | undefined;
      if (details) {
        const detailKeys = Object.keys(details);
        const mpKey = detailKeys.find(k => k === 'momentum_pullback' || k.startsWith('momentum_pullback_'));
        const engKey = detailKeys.find(k => k === 'engulfing' || k.startsWith('engulfing_'));
        const pbcKey = detailKeys.find(k => k === 'macd_pbc' || k.startsWith('macd_pbc_'));
        const ordered = [mpKey, engKey, pbcKey].filter(Boolean) as string[];
        for (const sigKey of ordered) {
          const d = details[sigKey];
          if (!d) continue;
          if (direction === 'LONG') {
            boundary = (useBody && d.body_low !== undefined) ? d.body_low : (d.pattern_low ?? d.body_low);
          } else {
            boundary = (useBody && d.body_high !== undefined) ? d.body_high : (d.pattern_high ?? d.body_high);
          }
          if (boundary !== undefined && boundary > 0) break;
        }
      }
      if (boundary && boundary > 0) {
        initialSl = boundary;
        structuralSlResolved = true;
      } else if (slOobAction === 'reject') {
        onRejectReason?.('sl_bounds', 'missing structural SL boundary');
        return false;
      }
    } else if (config.sl_type === 'supertrend') {
      let supertrendSl: number | undefined;
      if (details) {
        const stKey = Object.keys(details).find(
          k => k === 'supertrend' || k.startsWith('supertrend_') || k === 'exit_supertrend',
        );
        if (stKey && typeof details[stKey]?.slPrice === 'number' && details[stKey].slPrice > 0) {
          supertrendSl = details[stKey].slPrice;
        }
      }
      if (supertrendSl && supertrendSl > 0) {
        initialSl = supertrendSl;
        structuralSlResolved = true;
      } else if (slOobAction === 'reject') {
        onRejectReason?.('sl_bounds', 'missing supertrend SL');
        return false;
      }
    } else if (config.sl_type === 'atr_swing') {
      const slTf = (!config.sl_lookback_timeframe || config.sl_lookback_timeframe === 'default')
        ? effectiveScanTf
        : config.sl_lookback_timeframe;
      const atrCandles = slTf === candlesTf
        ? (candles || [])
        : ((alignedTfMap && alignedTfMap.get(slTf)) || []);
      const atrStop = computeAtrSwingStop(entryPrice, direction, atrCandles, {
        atrPeriod: Math.max(2, Number(config.sl_atr_period ?? 14) || 14),
        swingLookback: Math.max(2, Number(config.sl_lookback_period ?? 8) || 8),
        bufferAtr: Math.max(0, Number(config.sl_atr_buffer_mult ?? 0.2)),
        minAtr: Math.max(0.1, Number(config.sl_min_atr ?? 1.2)),
        maxAtr: Math.max(0.1, Number(config.sl_max_atr ?? 2.5)),
        outOfBoundsAction: slOobAction === 'reject' ? 'reject' : 'clamp',
        fallbackPct: slDistPct,
        endIdx: atrCandles === candles ? currentIndex : undefined,
      });
      if (!atrStop.sufficientData) {
        if (slOobAction === 'reject') {
          onRejectReason?.('sl_bounds', 'ATR swing insufficient data');
          return false;
        }
        initialSl = atrStop.slPrice;
      } else if (atrStop.rejected) {
        onRejectReason?.('sl_bounds', 'ATR swing stop out of bounds');
        return false;
      } else {
        initialSl = atrStop.slPrice;
      }
    }

    // Apply SL floor/ceiling clamping or rejection AFTER structural SL computation (matching RiskEngine.computeSl)
    // Skip clamping when structural data was unavailable and fell back to pct SL (matches RiskEngine fallback path).
    if (isStructuralSl && structuralSlResolved) {
      const minPct = config.sl_min_pct ?? 0.3;
      const maxPct = config.sl_max_pct ?? 3.0;
      const action = config.sl_out_of_bounds_action || 'clamp';

      // Guard wrong-side structural SL
      const wrongSide = direction === 'LONG' ? initialSl >= entryPrice : initialSl <= entryPrice;
      if (wrongSide) {
        if (action === 'reject') {
          onRejectReason?.('sl_bounds', 'structural SL on wrong side');
          return false;
        }
        initialSl = direction === 'LONG'
          ? entryPrice * (1 - minPct / 100)
          : entryPrice * (1 + minPct / 100);
      }

      const distPct = (Math.abs(entryPrice - initialSl) / entryPrice) * 100;
      if (minPct > 0 && distPct < minPct) {
        if (action === 'reject') {
          onRejectReason?.('sl_bounds', `SL ${distPct.toFixed(2)}% < min ${minPct}%`);
          return false;
        }
        initialSl = direction === 'LONG'
          ? entryPrice * (1 - minPct / 100)
          : entryPrice * (1 + minPct / 100);
      } else if (maxPct > 0 && distPct > maxPct) {
        if (action === 'reject') {
          onRejectReason?.('sl_bounds', `SL ${distPct.toFixed(2)}% > max ${maxPct}%`);
          return false;
        }
        initialSl = direction === 'LONG'
          ? entryPrice * (1 - maxPct / 100)
          : entryPrice * (1 + maxPct / 100);
      }
    }

    const riskPct = adaptiveDecision ? adaptiveDecision.effectiveRiskPct : (config.risk_pct_per_trade ?? 1.0);
    const riskUsdt = balance * (riskPct / 100);
    if (riskUsdt <= 0) {
      onRejectReason?.('invalid_sizing', 'non-positive risk budget');
      return false;
    }

    const slDistAbs = Math.abs(entryPrice - initialSl);
    const qty = slDistAbs > 0 ? riskUsdt / slDistAbs : (riskUsdt / entryPrice);
    if (!Number.isFinite(qty) || qty <= 0) {
      onRejectReason?.('invalid_sizing', 'non-positive qty');
      return false;
    }

    // Fee Drag Gate (matches execution.service.ts max_fee_drag_pct)
    if (!passesFeeDragGate(entryPrice, initialSl, qty, config, 0.0008)) {
      const slPctActual = entryPrice > 0 ? (slDistAbs / entryPrice) * 100 : 0;
      onRejectReason?.('fee_drag', `SL ${slPctActual.toFixed(2)}% vs max fee drag`);
      return false;
    }

    let tpPrice: number | null = null;
    if (config.tp_mode === 'fixed' && config.tp_ratio) {
      tpPrice = direction === 'LONG'
        ? entryPrice + (slDistAbs * config.tp_ratio)
        : entryPrice - (slDistAbs * config.tp_ratio);
    }

    const isKnife = replay?.isKnife || details?.knife_catch?.fired || false;

    activePositions.set(symbol, {
      id: `bt_${symbol}_${entryTs}`,
      symbol,
      direction,
      entry_price: entryPrice,
      entry_ts: entryTs,
      entry_index: currentIndex,
      qty,
      initial_sl: initialSl,
      current_sl: initialSl,
      tp_price: tpPrice,
      risk_usdt: riskUsdt,
      initial_risk_usdt: riskUsdt,
      active_risk_usdt: riskUsdt,
      peak_rr: 0,
      is_knife: isKnife,
      trigger_candle_low: currentCandle.low,
      trigger_candle_high: currentCandle.high,
      trigger_candle_time: currentCandle.time,
      trigger_candle_timeframe: scanInterval || config.scan_interval || '5m',
      risk_scaling_mode: adaptiveDecision?.mode && adaptiveDecision.mode !== 'fixed' ? adaptiveDecision.mode : undefined,
      risk_multiplier: adaptiveDecision?.activeMultiplier ?? 1.0,
      risk_step: adaptiveDecision?.step ?? 0,
      regime_state: adaptiveDecision?.regimeState ?? 'neutral',
      martingale_threshold_reset: adaptiveDecision?.thresholdReset || false,
    });

    return true;
  }

  private async fetchHistoricalFunding(
    symbol: string, from: number, to: number, restBase: string, signal?: AbortSignal,
  ): Promise<HistoricalFundingEvent[]> {
    const key = `${restBase}:${symbol}`;
    const cached = this.fundingCache.get(key);
    if (cached && Date.now() - cached.fetchedAt <= this.CACHE_TTL_MS && cached.from <= from && cached.to >= to) {
      return cached.events.filter(event => event.time >= from && event.time <= to);
    }
    const events: HistoricalFundingEvent[] = [];
    let start = from;
    try {
      // 1,000 observations per request, including symbols with hourly funding.
      for (let page = 0; start <= to && page < 30; page++) {
        if (signal?.aborted) throw new Error('Backtest cancelled');
        const url = `${restBase}/fapi/v1/fundingRate?symbol=${encodeURIComponent(symbol)}&startTime=${start}&endTime=${to}&limit=1000`;
        const run = () => typeof this.binanceClientFactory.proxyFetch === 'function'
          ? this.binanceClientFactory.proxyFetch(url, { signal: AbortSignal.timeout(15000) })
          : fetch(url, { signal: AbortSignal.timeout(15000) });
        const response = typeof this.binanceClientFactory.genericRequest === 'function'
          ? await this.binanceClientFactory.genericRequest(run, `backtest.funding:${symbol}`, false, { estimatedWeight: 1, isBulk: true })
          : await run();
        if (!response?.ok) throw new Error(`HTTP ${response?.status ?? 'unknown'}`);
        const rows = await response.json();
        if (!Array.isArray(rows)) throw new Error('Invalid response');
        let last = start - 1;
        for (const row of rows) {
          const time = Number(row.fundingTime), rate = Number(row.fundingRate), markPrice = Number(row.markPrice);
          if (row.symbol !== symbol || row.fundingRate == null || !Number.isFinite(rate)
            || !Number.isFinite(markPrice) || markPrice <= 0 || !Number.isFinite(time)
            || time <= last || time < start || time > to) throw new Error('Invalid funding observation');
          events.push({ time, rate, markPrice });
          last = time;
        }
        if (rows.length < 1000) { start = to + 1; break; }
        start = last + 1;
      }
      if (start <= to) throw new Error('Funding history truncated');
      // Funding intervals vary (1–8 hours). Reject known gaps rather than
      // reporting a fully funded simulation with missing settlements.
      const maxGap = 8 * 3600_000 + 60_000;
      let previous = from;
      for (const event of events) {
        if (event.time - previous > maxGap) throw new Error('Funding history has a gap');
        previous = event.time;
      }
      if (to - previous > maxGap) throw new Error('Funding history is incomplete');
      this.fundingCache.delete(key);
      this.fundingCache.set(key, { from, to, fetchedAt: Date.now(), events });
      // Keep the cache small and reusable across repeated preset tests.
      let count = Array.from(this.fundingCache.values()).reduce((n, v) => n + v.events.length, 0);
      while (this.fundingCache.size > 100 || count > 150_000) {
        const oldest = this.fundingCache.keys().next().value;
        if (oldest === undefined) break;
        count -= this.fundingCache.get(oldest)!.events.length;
        this.fundingCache.delete(oldest);
      }
      return events;
    } catch (err) {
      if (signal?.aborted) { const aborted = new Error('Backtest cancelled'); aborted.name = 'AbortError'; throw aborted; }
      throw new BadRequestException(`Cost-aware backtest unavailable: ${symbol} funding history could not be verified (${err instanceof Error ? err.message : String(err)}).`);
    }
  }

  private async sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
    if (ms <= 0) return;
    let remaining = ms;
    while (remaining > 0) {
      if (signal?.aborted) {
        const err = new Error('Backtest cancelled');
        err.name = 'AbortError';
        throw err;
      }
      const chunk = Math.min(remaining, 1000);
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          if (signal) signal.removeEventListener('abort', onAbort);
          resolve();
        }, chunk);
        const onAbort = () => {
          clearTimeout(timer);
          resolve();
        };
        if (signal) signal.addEventListener('abort', onAbort, { once: true });
      });
      remaining -= chunk;
    }
    if (signal?.aborted) {
      const err = new Error('Backtest cancelled');
      err.name = 'AbortError';
      throw err;
    }
  }

  private async fetchHistoricalCandles(
    symbol: string,
    interval: string,
    totalCount: number,
    restBase: string = ENGINE_CONSTANTS.BINANCE_REST_BASE,
    options?: {
      signal?: AbortSignal;
      onBatchProgress?: (info: {
        batch: number;
        totalBatches: number;
        loaded: number;
        needed: number;
        pausedForRateLimit?: boolean;
        waitSec?: number;
      }) => void;
    },
  ): Promise<HistoricalFetchResult> {
    const signal = options?.signal;
    const onBatchProgress = options?.onBatchProgress;
    const throwIfAborted = () => {
      if (signal?.aborted) {
        const err = new Error('Backtest cancelled');
        err.name = 'AbortError';
        throw err;
      }
    };
    throwIfAborted();
    // Superset cache key: share cached history across different periods/warmups on the same (restBase, symbol, interval)
    const cacheKey = buildCandleCacheKey(restBase, symbol, interval);
    const now = Date.now();
    const cachedSlice = lookupSupersetCandleCache(
      this.candleCacheMap,
      cacheKey,
      totalCount,
      now,
      this.CACHE_TTL_MS,
    );

    if (cachedSlice) {
      return { candles: cachedSlice };
    }

    // Reuse hot in-memory KlineStore candles first if already warm, native, and fresh (0 DB + 0 REST weight)
    const intervalMs = this.parseIntervalToMs(interval);
    if (
      typeof this.klineStore?.peekRawCandles === 'function' &&
      !this.klineStore?.isSynthesizedOnly?.(symbol, interval)
    ) {
      try {
        const memCandles = this.klineStore.peekRawCandles(symbol, interval);
        if (
          Array.isArray(memCandles) &&
          memCandles.length >= totalCount &&
          now - memCandles[memCandles.length - 1].time <= intervalMs * 2
        ) {
          const trimmed = memCandles.slice(-totalCount).map(c => {
            const isClosed = Number.isFinite(c.closeTime)
              ? Number(c.closeTime) <= now
              : (c.time + intervalMs <= now);
            return { ...c, isClosed, isFinal: isClosed };
          });
          this.putCandleCache(cacheKey, trimmed, now);
          return { candles: trimmed };
        }
      } catch {
        // Fall through to DB / queued REST fetch
      }
    }

    // Reuse warm local PostgreSQL HTF klines when available and fresh to avoid unnecessary Binance REST weight
    if (
      interval !== '1m' &&
      totalCount <= 1500 &&
      typeof (this.klineStore as any)?.queryHistoricalFromDb === 'function'
    ) {
      try {
        const dbCandles = await this.klineStore.queryHistoricalFromDb(symbol, interval, totalCount);
        if (
          Array.isArray(dbCandles) &&
          dbCandles.length >= totalCount &&
          now - dbCandles[dbCandles.length - 1].time <= intervalMs * 2
        ) {
          const trimmed = dbCandles.slice(-totalCount).map(c => {
            const isClosed = Number.isFinite(c.closeTime)
              ? Number(c.closeTime) <= now
              : (c.time + intervalMs <= now);
            return { ...c, isClosed, isFinal: isClosed };
          });
          this.putCandleCache(cacheKey, trimmed, now);
          return { candles: trimmed };
        }
      } catch {
        // Fall through to Binance REST fetch if DB query is unavailable
      }
    }

    let lastHttpStatus: number | undefined;
    let lastErrorMessage: string | undefined;

    try {
      const batches: Candle[][] = [];
      let accumulatedCount = 0;
      let endTimeParam: number | null = null;
      let historyExhausted = false;
      // Allow up to 220 batches (220,000 candles = full 730d on 5m) while guarding memory on extreme 1m 730d requests
      const maxBatchCount = Math.min(Math.ceil(totalCount / 1000), 220);
      if (Math.ceil(totalCount / 1000) > 220) {
        this.logger.warn(
          `[Backtest] Capping ${symbol} ${interval} history request from ${totalCount} to 220,000 candles (220 batches).`,
        );
      }
      const useQueuedFetch = typeof (this.binanceClientFactory as any)?.genericRequest === 'function';
      const useProxyFetch = typeof (this.binanceClientFactory as any)?.proxyFetch === 'function';
      const MAX_LOAD_SHED_WAITS = 6;
      const MAX_TRANSIENT_RETRIES = 2;

      for (let b = 0; b < maxBatchCount; b++) {
        throwIfAborted();
        const needed = totalCount - accumulatedCount;
        if (needed <= 0) break;

        const limit = Math.min(needed, 1000);
        let url = `${restBase}/fapi/v1/klines?symbol=${symbol}&interval=${interval}&limit=${limit}`;
        if (endTimeParam) {
          url += `&endTime=${endTimeParam}`;
        }

        // Binance Futures klines weight table: [1,100)=1, [100,500)=2, [500,1000]=5, >1000=10
        const estimatedWeight = limit < 100 ? 1 : limit < 500 ? 2 : 5;
        let response: any;
        let loadShedWaits = 0;
        let transientRetries = 0;
        let batchFailed = false;

        while (true) {
          throwIfAborted();
          try {
            const doFetch = () =>
              useProxyFetch
                ? this.binanceClientFactory.proxyFetch(url, { signal: AbortSignal.timeout(15000) })
                : fetch(url, { signal: AbortSignal.timeout(15000) });

            // AGENTS.md §8: Route all Binance REST calls through BinanceRequestQueue for centralized throttling & IP reputation protection
            response = useQueuedFetch
              ? await this.binanceClientFactory.genericRequest(
                  doFetch,
                  `backtest.klines:${symbol}:${interval}`,
                  false,
                  { estimatedWeight, isBulk: true },
                )
              : await doFetch();
          } catch (reqErr: any) {
            if (signal?.aborted) {
              throwIfAborted();
            }
            const errMsg = reqErr instanceof Error ? reqErr.message : String(reqErr);
            const statusMatch = errMsg.match(/HTTP\s+(\d{3})/);
            const status = statusMatch ? parseInt(statusMatch[1], 10) : (errMsg.includes('IP banned') ? 418 : undefined);
            const isFatalExchangeStatus = status === 451 || status === 429 || status === 418 || status === 400 || status === 401 || status === 403 || status === 404;
            const isLoadShed = !isFatalExchangeStatus && errMsg.includes('Load shedding active');
            const isTransientNet = !isFatalExchangeStatus && !isLoadShed && (
              status === 500 || status === 502 || status === 503 || status === 504 ||
              /timeout|timed out|aborted|ECONNRESET|ETIMEDOUT|EAI_AGAIN|fetch failed|network/i.test(errMsg)
            );

            if (isLoadShed && loadShedWaits < MAX_LOAD_SHED_WAITS) {
              loadShedWaits++;
              const msToNextMin = Math.min(65_000, Math.max(5_000, (60_000 - (Date.now() % 60_000)) + 1500));
              const waitSec = Math.ceil(msToNextMin / 1000);
              this.logger.warn(
                `[Backtest] Load shedding paused ${symbol} ${interval} batch ${b + 1}/${maxBatchCount}; waiting ${waitSec}s for rate-limit window reset (attempt ${loadShedWaits}/${MAX_LOAD_SHED_WAITS}).`,
              );
              onBatchProgress?.({
                batch: b + 1,
                totalBatches: maxBatchCount,
                loaded: accumulatedCount,
                needed: totalCount,
                pausedForRateLimit: true,
                waitSec,
              });
              await this.sleepAbortable(msToNextMin, signal);
              continue;
            }

            if (isTransientNet && transientRetries < MAX_TRANSIENT_RETRIES) {
              transientRetries++;
              const backoffMs = transientRetries === 1 ? 1000 : 2500;
              this.logger.warn(
                `[Backtest] Transient error on ${symbol} ${interval} batch ${b + 1}/${maxBatchCount} (${errMsg}); retrying in ${backoffMs}ms (${transientRetries}/${MAX_TRANSIENT_RETRIES}).`,
              );
              await this.sleepAbortable(backoffMs, signal);
              continue;
            }

            lastHttpStatus = status;
            lastErrorMessage = errMsg;
            if (lastHttpStatus === 451 || lastHttpStatus === 429 || lastHttpStatus === 418) {
              this.logger.warn(`[Backtest] Binance returned HTTP ${lastHttpStatus} fetching ${symbol} ${interval} klines via request queue.`);
            } else {
              this.logger.warn(`[Backtest] Queued kline fetch halted for ${symbol} ${interval}: ${errMsg}`);
            }
            batchFailed = true;
            break;
          }

          if (!response || !response.ok) {
            const status = response?.status;
            const isTransientHttp = status === 500 || status === 502 || status === 503 || status === 504;
            if (isTransientHttp && transientRetries < MAX_TRANSIENT_RETRIES) {
              transientRetries++;
              const backoffMs = transientRetries === 1 ? 1000 : 2500;
              this.logger.warn(
                `[Backtest] HTTP ${status} on ${symbol} ${interval} batch ${b + 1}/${maxBatchCount}; retrying in ${backoffMs}ms (${transientRetries}/${MAX_TRANSIENT_RETRIES}).`,
              );
              await this.sleepAbortable(backoffMs, signal);
              continue;
            }

            lastHttpStatus = status;
            lastErrorMessage = `HTTP ${status || 'error'} for ${symbol} ${interval}`;
            if (lastHttpStatus === 451 || lastHttpStatus === 429 || lastHttpStatus === 418) {
              this.logger.warn(`[Backtest] Binance returned HTTP ${lastHttpStatus} fetching ${symbol} ${interval} klines.`);
            }
            batchFailed = true;
            break;
          }

          break;
        }

        if (batchFailed) {
          break;
        }

        const raw = (await response.json()) as any[][];
        if (!Array.isArray(raw) || raw.length === 0) {
          if (accumulatedCount > 0) historyExhausted = true;
          break;
        }

        const batchCandles: Candle[] = raw.map(k => {
          const openTime = Number(k[0]);
          const closeTime = Number(k[6]);
          const isClosed = Number.isFinite(closeTime) ? closeTime <= now : (openTime + intervalMs <= now);
          return {
            time: openTime,
            open: parseFloat(String(k[1])),
            high: parseFloat(String(k[2])),
            low: parseFloat(String(k[3])),
            close: parseFloat(String(k[4])),
            volume: parseFloat(String(k[5])),
            closeTime,
            isClosed,
            isFinal: isClosed,
          };
        });

        batches.push(batchCandles);
        accumulatedCount += batchCandles.length;
        const earliestTime = batchCandles[0].time;
        endTimeParam = earliestTime - 1;

        onBatchProgress?.({
          batch: b + 1,
          totalBatches: maxBatchCount,
          loaded: accumulatedCount,
          needed: totalCount,
        });

        if (batchCandles.length < limit) {
          historyExhausted = true;
          break;
        }

        // Only apply manual pacing when BinanceRequestQueue is absent (e.g. unit-test mocks)
        if (!useQueuedFetch && b + 1 < maxBatchCount) {
          await this.sleepAbortable(100, signal);
        }
      }

      // Assemble batches chronologically in a single O(N) pass instead of O(B^2) repeated concat
      const accumulatedCandles: Candle[] = [];
      for (let i = batches.length - 1; i >= 0; i--) {
        const batch = batches[i];
        for (let j = 0; j < batch.length; j++) {
          accumulatedCandles.push(batch[j]);
        }
      }

      // Only cache complete fetches so transient errors/load-shedding never poison the superset cache with truncated history
      if (accumulatedCandles.length > 0 && !lastErrorMessage && !lastHttpStatus) {
        this.putCandleCache(cacheKey, accumulatedCandles, now, historyExhausted);
      }

      return {
        candles: accumulatedCandles,
        httpStatus: lastHttpStatus,
        errorMessage: lastErrorMessage,
      };
    } catch (err: any) {
      if (err?.name === 'AbortError' || signal?.aborted) {
        throw err;
      }
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Failed to fetch historical klines for ${symbol} (${interval}): ${msg}`);
      return {
        candles: [],
        httpStatus: lastHttpStatus,
        errorMessage: msg,
      };
    }
  }

  private parseIntervalToMs(interval: string): number {
    if (!interval) return 5 * 60 * 1000;
    const unit = interval.slice(-1);
    const val = parseInt(interval.slice(0, -1), 10) || 5;
    switch (unit) {
      case 'm': return val * 60 * 1000;
      case 'h': return val * 60 * 60 * 1000;
      case 'd': return val * 24 * 60 * 60 * 1000;
      case 'w': return val * 7 * 24 * 60 * 60 * 1000;
      case 'M': return val * 30 * 24 * 60 * 60 * 1000;
      default: return val * 60 * 1000;
    }
  }
}
