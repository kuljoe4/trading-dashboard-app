import { Logger } from '@nestjs/common';
import { KlineStoreService, Candle } from './kline_store.service';
import { MacdPatternResult, MacdDivConvMode } from './macd_divergence';
import {
  MacdPullbackCountMode,
  MacdPullbackEvaluation,
  findLatestEmaDualCross,
} from './macd_pullback_limit';
import {
  BoundedIndicatorCache,
  EfficiencyRatioResult,
  NoiseBandResult,
  EfficiencyRatioMode,
  NoiseBandAnchor,
  NoiseBandVolMethod,
  NoiseBandMode,
} from './efficiency-noise.util';
import { SessionConfig } from '../models/SessionConfig';

export interface ExtendedHistoryProvider {
  /**
   * Synchronously prepends cached finalized historical candles strictly older than `liveCandles[0].time`,
   * or returns `liveCandles` when no cached extended history exists.
   */
  getStitchedCandles(symbol: string, interval: string, liveCandles: Candle[]): Candle[];
  /**
   * Requests an asynchronous, deduplicated DB-first -> single-shot REST backfill back toward `targetStartTime`
   * (or the latest EMA cross if `targetStartTime` is omitted).
   */
  requestHistoryBackfill(
    symbol: string,
    interval: string,
    opts: {
      earliestLoadedTime?: number;
      targetStartTime?: number;
      currentCount: number;
      maxPullbacks?: number;
      allowRestBackfill?: boolean;
    },
  ): { pending: boolean; exhausted: boolean };
}

export interface SignalDetail {
  fired: boolean;
  status?: 'approaching' | 'fired' | 'blocked' | 'stale';
  rejected?: boolean;
  value: number;
  threshold: number;
  prevFast?: number;
  prevSlow?: number;
  unit: string;
  metric: string;
  description: string;
  insufficientData?: boolean;
  threshold_is_price?: boolean;
  pattern_low?: number;
  pattern_high?: number;
  body_low?: number;
  body_high?: number;
  streak_start?: number;
  streak_end?: number;
  streak_start_ts?: number;
  streak_end_ts?: number;
  slPrice?: number;
  mode?: string;
  expansion_pct?: number;
  max_expansion_pct?: number;
  evaluated_at_ms?: number;
  candleCount?: number;
  requiredCandles?: number;
  [key: string]: any;
}

export class SignalEngineCaches {
  public static readonly MACD_DIV_CACHE_MAX = 200;
  public static readonly EMA_CROSS_ANCHOR_CACHE_MAX = 500;

  public readonly warningCache: Set<string> = new Set();
  public readonly warmupCache = new WeakMap<SessionConfig, number>();
  public readonly emaCache = new Map<string, { value: number; insufficientData: boolean }>();
  public readonly emaDualCache = new Map<string, { values: [number, number]; insufficientData: boolean }>();
  public readonly multiplierCache = new Map<number, number>();
  public readonly paramResolutionCache = new WeakMap<object, Map<string, any>>();
  public readonly emaStableCache = new Map<string, { time: number; value: number; count: number }>();
  public readonly smaStableCache = new Map<string, { time: number; value: number; count: number }>();
  public readonly macdCache = new Map<string, { macdLine: number[]; signalLine: number[]; histogram: number[]; insufficientData: boolean }>();
  public readonly macdStableCache = new Map<string, {
    prevFastEma: number;
    prevSlowEma: number;
    prevSignalEma: number;
    baseMacdLine: number[];
    baseSignalLine: number[];
    baseHistogram: number[];
    insufficientData: boolean;
    lastClose: number;
    lastResult: { macdLine: number[]; signalLine: number[]; histogram: number[]; insufficientData: boolean };
  }>();
  public readonly macdDivCache = new Map<string, { result: MacdPatternResult | null }>();
  public readonly supertrendCache = new Map<string, {
    prevAtr: number;
    prevFinalUpper: number;
    prevFinalLower: number;
    prevST: number;
    baseSupertrend: number[];
    baseDirection: ('up' | 'down')[];
    insufficientData: boolean;
    lastClose: number;
    lastHigh: number;
    lastLow: number;
    lastResult: { supertrend: number[]; direction: ('up' | 'down')[]; insufficientData: boolean };
  }>();
  public readonly emaCrossAnchorCache = new Map<string, ReturnType<typeof findLatestEmaDualCross>>();
  public readonly erCache = new BoundedIndicatorCache<EfficiencyRatioResult>(1000);
  public readonly noiseBandCache = new BoundedIndicatorCache<NoiseBandResult>(1000);
  public readonly erHysteresisCache = new BoundedIndicatorCache<boolean>(500);
  public readonly regimeIndicatorCache = new BoundedIndicatorCache<any>(1500);
  public readonly handlerResolutionCache = new Map<string, { baseType: string; handler: Function | null }>();

  public pruneCaches(activeSymbols?: Set<string>) {
    if (this.warningCache.size > 500) {
      this.warningCache.clear();
    }
    if (!activeSymbols || activeSymbols.size === 0) return;

    const pruneMapBySymbolPrefix = (map: Map<string, any>) => {
      for (const key of Array.from(map.keys())) {
        const sepIdx = key.indexOf(':');
        if (sepIdx > 0) {
          const sym = key.slice(0, sepIdx);
          if (!activeSymbols.has(sym)) {
            map.delete(key);
          }
        }
      }
    };

    pruneMapBySymbolPrefix(this.emaCache);
    pruneMapBySymbolPrefix(this.emaDualCache);
    pruneMapBySymbolPrefix(this.emaStableCache);
    pruneMapBySymbolPrefix(this.smaStableCache);
    pruneMapBySymbolPrefix(this.macdCache);
    pruneMapBySymbolPrefix(this.macdStableCache);
    pruneMapBySymbolPrefix(this.macdDivCache);
    pruneMapBySymbolPrefix(this.emaCrossAnchorCache);
    pruneMapBySymbolPrefix(this.supertrendCache);
    this.erCache.pruneByActiveSymbols(activeSymbols);
    this.noiseBandCache.pruneByActiveSymbols(activeSymbols);
    this.erHysteresisCache.pruneByActiveSymbols(activeSymbols);
    this.regimeIndicatorCache.pruneByActiveSymbols(activeSymbols);
  }

  public clearCaches() {
    this.warningCache.clear();
    this.emaCache.clear();
    this.emaDualCache.clear();
    this.emaStableCache.clear();
    this.smaStableCache.clear();
    this.macdCache.clear();
    this.macdStableCache.clear();
    this.macdDivCache.clear();
    this.emaCrossAnchorCache.clear();
    this.supertrendCache.clear();
    this.erCache.clear();
    this.noiseBandCache.clear();
    this.erHysteresisCache.clear();
    this.regimeIndicatorCache.clear();
  }

  public clearBacktestCaches() {
    const purgeBacktestKeys = (map: Map<string, any>) => {
      for (const key of Array.from(map.keys())) {
        if (key.startsWith('__bt__:')) {
          map.delete(key);
        }
      }
    };
    purgeBacktestKeys(this.emaCache);
    purgeBacktestKeys(this.emaDualCache);
    purgeBacktestKeys(this.emaStableCache);
    purgeBacktestKeys(this.smaStableCache);
    purgeBacktestKeys(this.macdCache);
    purgeBacktestKeys(this.macdStableCache);
    purgeBacktestKeys(this.macdDivCache);
    purgeBacktestKeys(this.emaCrossAnchorCache);
    purgeBacktestKeys(this.supertrendCache);
    this.erCache.deleteByPrefix('__bt__:');
    this.noiseBandCache.deleteByPrefix('__bt__:');
    this.erHysteresisCache.deleteByPrefix('__bt__:');
    this.regimeIndicatorCache.deleteByPrefix('__bt__:');
  }
}

export interface SignalEngineContext {
  readonly logger: Logger;
  readonly klineStore: KlineStoreService;
  readonly caches: SignalEngineCaches;
  readonly extendedHistoryProvider: ExtendedHistoryProvider | null;
  readonly signalHandlers: Record<string, Function>;

  formatAdaptiveNumber(value: number, signed?: boolean): string;
  resolveSignalParam(
    params: any,
    signalType: string,
    baseSignalType: string,
    paramKey: string,
    defaultValue: any,
  ): any;
  resolveBaseSignalType(signalType: string): string;
  resolveEffectiveSignalInterval(config: SessionConfig, signalType: string, fallbackInterval: string): string;
  getRequiredWarmupForSignal(config: SessionConfig, signalType: string, purpose?: 'entry' | 'exit'): number;

  calculateSMA(
    candles: any[],
    start: number,
    end: number,
    symbol?: string,
    interval?: string,
    period?: number,
  ): number;
  calcEMAAt(
    candles: any[],
    index: number,
    period: number,
    interval: string,
    symbol?: string,
    metric?: string,
  ): { value: number; insufficientData: boolean };
  calcEMA(
    candles: any[],
    period: number,
    interval: string,
    symbol?: string,
    metric?: string,
  ): { value: number; insufficientData: boolean };
  calculateEMALastTwo(
    candles: any[],
    period: number,
    interval: string,
    symbol?: string,
  ): { values: [number, number]; insufficientData: boolean } | null;
  calculateMACD(
    candles: Candle[],
    fastPeriod: number,
    slowPeriod: number,
    signalPeriod: number,
    symbol?: string,
    interval?: string,
  ): { macdLine: number[]; signalLine: number[]; histogram: number[]; insufficientData: boolean };
  calculateSupertrend(
    candles: Candle[],
    period: number,
    multiplier: number,
    symbol?: string,
    interval?: string,
  ): { supertrend: number[]; direction: ('up' | 'down')[]; insufficientData: boolean };

  getCachedEfficiencyRatio(
    symbol: string,
    interval: string,
    candles: Candle[],
    opts: { period: number; minThreshold: number; directional: boolean; mode: EfficiencyRatioMode },
    isBacktest: boolean,
  ): EfficiencyRatioResult;
  getCachedNoiseBand(
    symbol: string,
    interval: string,
    candles: Candle[],
    opts: {
      anchor: NoiseBandAnchor;
      lookback: number;
      multiplier: number;
      volMethod: NoiseBandVolMethod;
      mode: NoiseBandMode;
      maxExpansionPct: number;
      purpose: 'entry' | 'exit';
      positionSide?: 'LONG' | 'SHORT';
    },
    isBacktest: boolean,
  ): NoiseBandResult;
  getCachedRegimeResult<T>(
    kind: string,
    symbol: string,
    interval: string,
    candles: Candle[],
    paramTag: string,
    mode: 'completed' | 'live',
    isBacktest: boolean,
    computeFn: () => T,
  ): T;

  resolvePullbackLimitConfig(
    params: any,
    config: any,
    signalType: string,
    baseType: string,
    defaultMode?: MacdPullbackCountMode,
  ): { maxPullbacks: number; mode: MacdPullbackCountMode };
  formatPullbackRejectionDescription(evalRes: MacdPullbackEvaluation): string;
  buildPullbackFilterMeta(pullbackEval: MacdPullbackEvaluation | null): Record<string, any>;
  evaluateMacdPullbackLimitAfterEmaDual(opts: {
    symbol: string;
    config: any;
    interval: string;
    candles: Candle[];
    histogram: number[];
    fastPeriod?: number;
    slowPeriod: number;
    signalPeriod: number;
    side?: 'LONG' | 'SHORT';
    purpose?: 'entry' | 'exit';
    signalType: string;
    baseType: string;
    endBarIdx?: number;
    defaultMode?: MacdPullbackCountMode;
    selfEmaDual?: { fastPeriod: number; slowPeriod: number; useClosedOnly: boolean };
    allowHistoryFetch?: boolean;
  }): MacdPullbackEvaluation | null;
  scoreMacdDivConvForSymbol(
    symbol: string,
    interval: string,
    opts?: {
      mode?: MacdDivConvMode;
      pivotWindow?: number;
      fastPeriod?: number;
      slowPeriod?: number;
      signalPeriod?: number;
      preferredSide?: 'LONG' | 'SHORT' | 'BOTH';
      candles?: Candle[];
    },
  ): MacdPatternResult | null;
}

export function formatAdaptiveNumber(value: number, signed = false): string {
  if (!Number.isFinite(value)) return '0';
  if (value === 0) return signed ? '+0.00' : '0.00';
  const abs = Math.abs(value);
  let decimals = 2;
  if (abs < 0.000001) decimals = 8;
  else if (abs < 0.0001) decimals = 6;
  else if (abs < 0.01) decimals = 5;
  else if (abs < 1) decimals = 4;
  else if (abs < 10) decimals = 3;
  const formatted = abs.toFixed(decimals);
  const sign = value < 0 ? '-' : (signed ? '+' : '');
  return `${sign}${formatted}`;
}

export function resolveSignalParamWithCache(
  cache: WeakMap<object, Map<string, any>>,
  params: any,
  signalType: string,
  baseSignalType: string,
  paramKey: string,
  defaultValue: any,
): any {
  if (!params || typeof params !== 'object') return defaultValue;

  let paramMap = cache.get(params);
  if (!paramMap) {
    paramMap = new Map<string, any>();
    cache.set(params, paramMap);
  }

  const cacheKey = `${signalType}:${baseSignalType}:${paramKey}:${defaultValue}`;
  if (paramMap.has(cacheKey)) {
    return paramMap.get(cacheKey);
  }

  let result: any;
  if (signalType === baseSignalType) {
    result = params[paramKey] !== undefined ? params[paramKey] : defaultValue;
  } else {
    const suffix = signalType.substring(baseSignalType.length);
    const suffixedKey = `${paramKey}${suffix}`;
    if (params[suffixedKey] !== undefined) {
      result = params[suffixedKey];
    } else if (paramKey.startsWith(baseSignalType)) {
      const replacedKey = signalType + paramKey.substring(baseSignalType.length);
      if (params[replacedKey] !== undefined) {
        result = params[replacedKey];
      } else {
        result = params[paramKey] !== undefined ? params[paramKey] : defaultValue;
      }
    } else {
      result = params[paramKey] !== undefined ? params[paramKey] : defaultValue;
    }
  }

  paramMap.set(cacheKey, result);
  return result;
}
