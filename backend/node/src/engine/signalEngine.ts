import { Injectable, Logger } from '@nestjs/common';
import { KlineStoreService, Candle } from './kline_store.service';
import { SessionConfig } from '../models/SessionConfig';
import { MacdDivConvMode, MacdPatternResult } from './macd_divergence';
import { MacdPullbackCountMode, MacdPullbackEvaluation } from './macd_pullback_limit';
import {
  EfficiencyRatioResult,
  NoiseBandResult,
  EfficiencyRatioMode,
  NoiseBandAnchor,
  NoiseBandVolMethod,
  NoiseBandMode,
} from './efficiency-noise.util';
import { evaluateErHysteresis } from './regime-pullback.util';
import {
  ExtendedHistoryProvider,
  SignalDetail,
  SignalEngineCaches,
  SignalEngineContext,
  formatAdaptiveNumber as formatAdaptiveNumberUtil,
  resolveSignalParamWithCache,
} from './signal-engine.types';
import {
  resolveBaseSignalType as resolveBaseSignalTypeHelper,
  resolveEffectiveSignalInterval as resolveEffectiveSignalIntervalHelper,
  getRequiredWarmup as getRequiredWarmupHelper,
  getRequiredWarmupForSignal as getRequiredWarmupForSignalHelper,
  getRequiredWarmupForInterval as getRequiredWarmupForIntervalHelper,
} from './signal-engine.warmup';
import {
  calculateEMALastTwoAt as calculateEMALastTwoAtHelper,
  calculateSMA as calculateSMAHelper,
  calculateEMAAt as calculateEMAAtHelper,
  calculateMACDLast as calculateMACDLastHelper,
  calculateMACD as calculateMACDHelper,
  calculateSupertrend as calculateSupertrendHelper,
  getCachedEfficiencyRatio as getCachedEfficiencyRatioHelper,
  getCachedNoiseBand as getCachedNoiseBandHelper,
  getCachedRegimeResult as getCachedRegimeResultHelper,
} from './signal-engine.indicators';
import {
  momentumPctSignal as momentumPctSignalHelper,
  breakoutHlSignal as breakoutHlSignalHelper,
  engulfingSignal as engulfingSignalHelper,
  maSignal as maSignalHelper,
  emaSignal as emaSignalHelper,
  emaDualSignal as emaDualSignalHelper,
  emaDualCrossSignal as emaDualCrossSignalHelper,
  emaDualCloseSignal as emaDualCloseSignalHelper,
  emaCloseSignal as emaCloseSignalHelper,
} from './signal-engine.core';
import {
  resolvePullbackLimitConfig as resolvePullbackLimitConfigHelper,
  formatPullbackRejectionDescription as formatPullbackRejectionDescriptionHelper,
  buildPullbackFilterMeta as buildPullbackFilterMetaHelper,
  evaluateMacdPullbackLimitAfterEmaDual as evaluateMacdPullbackLimitAfterEmaDualHelper,
  macdImpulseSignal as macdImpulseSignalHelper,
  macdPbcSignal as macdPbcSignalHelper,
  scoreMacdDivConvForSymbol as scoreMacdDivConvForSymbolHelper,
  macdDivergenceSignal as macdDivergenceSignalHelper,
  macdFadeSignal as macdFadeSignalHelper,
} from './signal-engine.macd';
import {
  knifeCatchSignal as knifeCatchSignalHelper,
  supertrendSignal as supertrendSignalHelper,
  htfBreakoutSignal as htfBreakoutSignalHelper,
  triggerCandleExitSignal as triggerCandleExitSignalHelper,
  efficiencyRatioSignal as efficiencyRatioSignalHelper,
  noiseBandSignal as noiseBandSignalHelper,
  adxSignal as adxSignalHelper,
  choppinessSignal as choppinessSignalHelper,
  emaSlopeSignal as emaSlopeSignalHelper,
  atrPercentileSignal as atrPercentileSignalHelper,
  relativeVolumeSignal as relativeVolumeSignalHelper,
  momentumPullbackSignal as momentumPullbackSignalHelper,
  vwapFilterSignal as vwapFilterSignalHelper,
  bnfDeviationSignal as bnfDeviationSignalHelper,
  bnfMaExitSignal as bnfMaExitSignalHelper,
  maCompressionSignal as maCompressionSignalHelper,
} from './signal-engine.filters';

export { ExtendedHistoryProvider, SignalDetail };

@Injectable()
export class SignalEngineService implements SignalEngineContext {
  public readonly logger = new Logger(SignalEngineService.name);
  public readonly caches = new SignalEngineCaches();
  public extendedHistoryProvider: ExtendedHistoryProvider | null = null;

  private get emaCache() {
    return this.caches.emaCache;
  }

  private get emaDualCache() {
    return this.caches.emaDualCache;
  }

  private get multiplierCache() {
    return this.caches.multiplierCache;
  }

  private get emaStableCache() {
    return this.caches.emaStableCache;
  }

  private get smaStableCache() {
    return this.caches.smaStableCache;
  }

  private get macdCache() {
    return this.caches.macdCache;
  }

  private get macdStableCache() {
    return this.caches.macdStableCache;
  }

  private get macdDivCache() {
    return this.caches.macdDivCache;
  }

  private get supertrendCache() {
    return this.caches.supertrendCache;
  }

  private get emaCrossAnchorCache() {
    return this.caches.emaCrossAnchorCache;
  }

  private get erCache() {
    return this.caches.erCache;
  }

  private get noiseBandCache() {
    return this.caches.noiseBandCache;
  }

  private get erHysteresisCache() {
    return this.caches.erHysteresisCache;
  }

  private get regimeIndicatorCache() {
    return this.caches.regimeIndicatorCache;
  }

  public readonly signalHandlers: Record<
    string,
    (
      symbol: string,
      config: any,
      interval: string,
      side?: 'LONG' | 'SHORT',
      purpose?: 'entry' | 'exit',
      candles?: Candle[],
      minimal?: boolean,
      signalType?: string,
      trade?: any,
    ) => boolean | SignalDetail
  > = {
    momentum_pct: this.momentumPctSignal.bind(this),
    breakout_hl: this.breakoutHlSignal.bind(this),
    engulfing: this.engulfingSignal.bind(this),
    ma: this.maSignal.bind(this),
    ema: this.emaSignal.bind(this),
    ema_cross: this.emaSignal.bind(this),
    ema_price_cross: this.emaSignal.bind(this),
    ema_dual: this.emaDualSignal.bind(this),
    ema_dual_cross: this.emaDualCrossSignal.bind(this),
    ema_close: this.emaCloseSignal.bind(this),
    ema_dual_close: this.emaDualCloseSignal.bind(this),
    macd_impulse: this.macdImpulseSignal.bind(this),
    macd_fade: this.macdFadeSignal.bind(this),
    macd_pbc: this.macdPbcSignal.bind(this),
    macd_divergence: this.macdDivergenceSignal.bind(this),
    macd_convergence: this.macdDivergenceSignal.bind(this),
    supertrend: this.supertrendSignal.bind(this),
    knife_catch: this.knifeCatchSignal.bind(this),
    htf_breakout: this.htfBreakoutSignal.bind(this),
    prev_day_breakout: this.htfBreakoutSignal.bind(this),
    trigger_candle_exit: this.triggerCandleExitSignal.bind(this),
    entry_candle_boundary: this.triggerCandleExitSignal.bind(this),
    efficiency_ratio: this.efficiencyRatioSignal.bind(this),
    noise_band: this.noiseBandSignal.bind(this),
    adx: this.adxSignal.bind(this),
    choppiness: this.choppinessSignal.bind(this),
    ema_slope: this.emaSlopeSignal.bind(this),
    atr_percentile: this.atrPercentileSignal.bind(this),
    relative_volume: this.relativeVolumeSignal.bind(this),
    momentum_pullback: this.momentumPullbackSignal.bind(this),
    vwap_filter: this.vwapFilterSignal.bind(this),
    bnf_deviation: this.bnfDeviationSignal.bind(this),
    bnf_ma_exit: this.bnfMaExitSignal.bind(this),
    ma_compression: this.maCompressionSignal.bind(this),
  };

  constructor(public readonly klineStore: KlineStoreService) {}

  public setExtendedHistoryProvider(provider: ExtendedHistoryProvider | null) {
    this.extendedHistoryProvider = provider;
  }

  public formatAdaptiveNumber(value: number, signed = false): string {
    return formatAdaptiveNumberUtil(value, signed);
  }

  public resolveSignalParam(
    params: any,
    signalType: string,
    baseSignalType: string,
    paramKey: string,
    defaultValue: any,
  ): any {
    return resolveSignalParamWithCache(
      this.caches.paramResolutionCache,
      params,
      signalType,
      baseSignalType,
      paramKey,
      defaultValue,
    );
  }

  public resolveBaseSignalType(signalType: string): string {
    return resolveBaseSignalTypeHelper(this, signalType);
  }

  public resolveEffectiveSignalInterval(config: SessionConfig, signalType: string, fallbackInterval: string): string {
    return resolveEffectiveSignalIntervalHelper(this, config, signalType, fallbackInterval);
  }

  getRequiredWarmup(config: SessionConfig): number {
    return getRequiredWarmupHelper(this, config);
  }

  public getRequiredWarmupForSignal(config: SessionConfig, signalType: string, purpose: 'entry' | 'exit' = 'entry'): number {
    return getRequiredWarmupForSignalHelper(this, config, signalType, purpose);
  }

  public getRequiredWarmupForInterval(
    config: SessionConfig,
    targetInterval: string,
    purpose: 'entry' | 'exit' = 'entry',
    activeSignalsOverride?: string[],
  ): number {
    return getRequiredWarmupForIntervalHelper(this, config, targetInterval, purpose, activeSignalsOverride);
  }

  checkEntry(
    symbol: string,
    config: SessionConfig,
    interval: string = '1m',
    side?: 'LONG' | 'SHORT',
    purpose: 'entry' | 'exit' = 'entry',
    minimal: boolean = false,
    passedCandles?: Candle[],
    trade?: any,
    candlesByInterval?: Map<string, Candle[]>,
  ): { allFired: boolean; firedSignals: string[]; reason: string; details?: Record<string, SignalDetail> } {
    const evaluatedAtMs = Date.now();
    const activeSignals = purpose === 'exit'
      ? [
          ...(config.exit_signals || []),
          ...(config.trigger_candle_exit_enabled && !(config.exit_signals || []).includes('trigger_candle_exit') ? ['trigger_candle_exit'] : []),
        ]
      : (config.enabled_signals || []);
    if (activeSignals.length === 0) {
      return {
        allFired: false,
        firedSignals: [],
        reason: purpose === 'exit' ? 'No exit signals enabled' : 'No signals enabled',
      };
    }

    const logic = purpose === 'exit' ? (config.exit_signal_logic || 'any') : (config.signal_logic || 'all');
    const requiredConfigured = purpose === 'exit' ? (config.required_exit_signals || []) : (config.required_signals || []);

    let requiredSet: string[] = [];
    let optionalSet: string[] = [];

    if (logic === 'combo') {
      if (requiredConfigured.length > 0) {
        requiredSet = activeSignals.filter((s) => requiredConfigured.includes(s));
        optionalSet = activeSignals.filter((s) => !requiredConfigured.includes(s));
      } else {
        const baseSignals = activeSignals.filter((s) => {
          let base = s;
          const lastUnderscore = s.lastIndexOf('_');
          if (lastUnderscore > 0) {
            const potentialBase = s.substring(0, lastUnderscore);
            if (/^\d+$/.test(s.substring(lastUnderscore + 1)) && this.signalHandlers[potentialBase]) base = potentialBase;
          }
          return s === base;
        });
        if (baseSignals.length > 0 && baseSignals.length < activeSignals.length) {
          requiredSet = baseSignals;
          optionalSet = activeSignals.filter((s) => !baseSignals.includes(s));
        } else {
          requiredSet = [activeSignals[0]];
          optionalSet = activeSignals.slice(1);
        }
      }
    }

    const candles = candlesByInterval
      ? (candlesByInterval.get(interval) || passedCandles || [])
      : (passedCandles || this.klineStore.getRawCandles(symbol, interval));

    const requiredWarmup = (passedCandles && !candlesByInterval)
      ? activeSignals.reduce((m, s) => {
          const bType = this.resolveBaseSignalType(s);
          if (bType === 'htf_breakout' || bType === 'prev_day_breakout') {
            return Math.max(m, 1);
          }
          return Math.max(m, this.getRequiredWarmupForSignal(config, s, purpose));
        }, 0)
      : this.getRequiredWarmupForInterval(config, interval, purpose, activeSignals);

    const onlyBreakoutSignals = activeSignals.every((s) => {
      const bType = this.resolveBaseSignalType(s);
      return bType === 'htf_breakout' || bType === 'prev_day_breakout';
    });

    if (requiredWarmup > 0 && candles.length < requiredWarmup && (minimal || !onlyBreakoutSignals)) {
      return {
        allFired: false,
        firedSignals: [],
        reason: `Indicator warm-up in progress (${candles.length}/${requiredWarmup} candles on ${interval})`,
        details: minimal ? undefined : {
          warmup: {
            fired: false,
            value: candles.length,
            threshold: requiredWarmup,
            unit: 'candles',
            metric: 'Warmup',
            description: `Waiting for mathematical convergence on ${interval}`,
            insufficientData: true,
            timeframe: interval,
            candleCount: candles.length,
            evaluated_at_ms: evaluatedAtMs,
          },
        },
      };
    }

    const erFilterEnabled = purpose === 'entry' && Boolean((config as any).er_filter_enabled);
    let erFilterEval: { passed: boolean; detail?: SignalDetail } | null = null;
    if (erFilterEnabled) {
      const erPeriod = Math.max(2, parseInt(String((config as any).er_filter_period ?? 10), 10) || 10);
      const erThreshold = Number((config as any).er_filter_min_threshold ?? 0.30);
      const erDirectional = Boolean((config as any).er_filter_directional ?? false);
      const erMode: EfficiencyRatioMode = (config as any).er_filter_mode === 'live' ? 'live' : 'completed';
      const erHystEnabled = Boolean((config as any).er_hysteresis_enabled ?? false);
      const erHystDisable = Number((config as any).er_hysteresis_disable_threshold ?? 0.25);
      const isBt = Boolean(candlesByInterval || (config as any)._bt_candles_by_interval);
      const erRes = this.getCachedEfficiencyRatio(symbol, interval, candles, {
        period: erPeriod,
        minThreshold: erThreshold,
        directional: erDirectional,
        mode: erMode,
      }, isBt);

      let erRegimeAllowed = erRes.sufficientData && erRes.er >= erRes.threshold;
      let hystState: string | undefined;
      let effDisableThreshold: number | undefined;
      if (erHystEnabled) {
        const hystKey = `${isBt ? '__bt__:' : ''}${symbol}:${interval}:${config.strategy_label || 'base'}`;
        const prevEnabled = this.caches.erHysteresisCache.get(hystKey);
        const hyst = evaluateErHysteresis(erRes, prevEnabled, {
          enableThreshold: erThreshold,
          disableThreshold: erHystDisable,
        });
        if (erRes.sufficientData) {
          this.caches.erHysteresisCache.set(hystKey, hyst.enabled);
        }
        erRegimeAllowed = erRes.sufficientData && hyst.enabled;
        hystState = hyst.state;
        effDisableThreshold = hyst.disableThreshold;
      }

      const dirOk = !erDirectional || !side || erRes.direction === side;
      const passed = erRegimeAllowed && dirOk;

      if (minimal && !passed) {
        return { allFired: false, firedSignals: [], reason: 'minimal' };
      }

      if (!minimal) {
        const status: SignalDetail['status'] = !erRes.sufficientData
          ? 'approaching'
          : passed
            ? 'fired'
            : 'blocked';
        erFilterEval = {
          passed,
          detail: {
            fired: passed,
            status,
            rejected: erRes.sufficientData && !passed,
            value: erRes.er,
            threshold: erRes.threshold,
            unit: 'ER',
            metric: 'efficiency_ratio',
            description: !erRes.sufficientData
              ? `ER chop filter warming up (${candles.length}/${erPeriod + 2} bars on ${interval})`
              : passed
                ? erHystEnabled
                  ? `ER ${erRes.er.toFixed(2)} ${hystState === 'HOLD_ON' ? `held ON (>${effDisableThreshold?.toFixed(2)})` : `>= ${erRes.threshold.toFixed(2)}`} (${erRes.regime}${erDirectional ? ` · ${erRes.direction}` : ''})`
                  : `ER ${erRes.er.toFixed(2)} >= ${erRes.threshold.toFixed(2)} (${erRes.regime}${erDirectional ? ` · ${erRes.direction}` : ''})`
                : !dirOk && erRegimeAllowed
                  ? `ER ${erRes.er.toFixed(2)} direction ${erRes.direction} opposes ${side}`
                  : erHystEnabled
                    ? `Chop filter (${hystState}): ER ${erRes.er.toFixed(2)} (on >= ${erRes.threshold.toFixed(2)}, off <= ${effDisableThreshold?.toFixed(2)})`
                    : `Chop filter blocked: ER ${erRes.er.toFixed(2)} < ${erRes.threshold.toFixed(2)}`,
            insufficientData: !erRes.sufficientData,
            er: erRes.er,
            direction: erRes.direction,
            regime: erRes.regime,
            period: erRes.period,
            directional: erDirectional,
            mode: erMode,
            hysteresis_enabled: erHystEnabled,
            hysteresis_state: hystState,
            hysteresis_disable_threshold: effDisableThreshold,
            is_filter: true,
            timeframe: interval,
            evaluated_at_ms: evaluatedAtMs,
          },
        };
      }
    }

    const firedSignals: string[] = minimal ? [] : [];
    const failedSignals: string[] = minimal ? [] : [];
    const warmupReasons: string[] = [];
    const details: Record<string, SignalDetail> = minimal ? {} : {};
    if (!minimal && erFilterEval?.detail) {
      details['er_filter'] = erFilterEval.detail;
    }

    for (const signalType of activeSignals) {
      let resolved = this.caches.handlerResolutionCache.get(signalType);
      if (!resolved) {
        let baseSignalType = signalType;
        let handler = this.signalHandlers[signalType];

        if (!handler) {
          const lastUnderscore = signalType.lastIndexOf('_');
          if (lastUnderscore > 0) {
            const potentialBase = signalType.substring(0, lastUnderscore);
            if (this.signalHandlers[potentialBase]) {
              baseSignalType = potentialBase;
              handler = this.signalHandlers[potentialBase];
            }
          }
        }
        resolved = { baseType: baseSignalType, handler: handler || null };
        this.caches.handlerResolutionCache.set(signalType, resolved);
      }

      const { baseType: baseSignalType, handler } = resolved;

      if (!handler) {
        if (minimal) {
          if (logic === 'all') return { allFired: false, firedSignals: [], reason: 'minimal' };
          if (logic === 'combo' && requiredSet.includes(signalType)) return { allFired: false, firedSignals: [], reason: 'minimal' };
        } else {
          failedSignals.push(signalType);
        }
        continue;
      }

      try {
        let signalInterval = config.signal_timeframes?.[signalType] || config.signal_timeframes?.[baseSignalType] || interval;
        if (signalInterval === 'default') {
          signalInterval = interval;
        }
        const signalCandles = candlesByInterval
          ? (candlesByInterval.get(signalInterval) || (signalInterval === interval ? candles : []))
          : (passedCandles || ((signalInterval !== interval)
            ? this.klineStore.getRawCandles(symbol, signalInterval)
            : candles));

        const isCrossTfSplit = baseSignalType === 'htf_breakout' || baseSignalType === 'prev_day_breakout';
        if (!isCrossTfSplit) {
          const sigReqWarmup = this.getRequiredWarmupForSignal(config, signalType, purpose);
          if (signalCandles.length < sigReqWarmup) {
            const warmMsg = `Indicator warm-up in progress (${signalCandles.length}/${sigReqWarmup} candles on ${signalInterval} for ${signalType})`;
            if (minimal) {
              if (logic === 'all') return { allFired: false, firedSignals: [], reason: warmMsg };
              if (logic === 'combo' && requiredSet.includes(signalType)) return { allFired: false, firedSignals: [], reason: warmMsg };
              failedSignals.push(signalType);
              continue;
            }
            failedSignals.push(signalType);
            warmupReasons.push(warmMsg);
            details[signalType] = {
              fired: false,
              value: signalCandles.length,
              threshold: sigReqWarmup,
              unit: 'candles',
              metric: baseSignalType,
              description: `Timeframe ${signalInterval} warm-up in progress (${signalCandles.length}/${sigReqWarmup})`,
              insufficientData: true,
              timeframe: signalInterval,
              candleCount: signalCandles.length,
              requiredCandles: sigReqWarmup,
              evaluated_at_ms: evaluatedAtMs,
            };
            continue;
          }
        }

        const effectiveConfig = candlesByInterval
          ? ({ ...config, _bt_candles_by_interval: candlesByInterval } as any)
          : config;
        const result = handler(symbol, effectiveConfig, signalInterval, side, purpose, signalCandles, minimal, signalType, trade);
        const fired = typeof result === 'boolean' ? result : result.fired;

        if (fired) firedSignals.push(signalType);
        else failedSignals.push(signalType);

        if (!minimal) {
          if (typeof result !== 'boolean') {
            details[signalType] = { ...result, metric: result.metric || baseSignalType, evaluated_at_ms: evaluatedAtMs };
            if (result.insufficientData && result.description) {
              warmupReasons.push(result.description);
            }
          }
        } else {
          if (fired && logic === 'any') return { allFired: true, firedSignals: [], reason: 'minimal' };
          if (!fired && logic === 'all') return { allFired: false, firedSignals: [], reason: 'minimal' };
          if (!fired && logic === 'combo' && requiredSet.includes(signalType)) return { allFired: false, firedSignals: [], reason: 'minimal' };
        }
      } catch (error) {
        this.logger.warn(`Signal ${signalType} error for ${symbol}: ${error instanceof Error ? error.message : String(error)}`);
        if (minimal) {
          if (logic === 'all') return { allFired: false, firedSignals: [], reason: 'minimal' };
          if (logic === 'combo' && requiredSet.includes(signalType)) return { allFired: false, firedSignals: [], reason: 'minimal' };
        } else {
          failedSignals.push(signalType);
        }
      }
    }

    if (minimal) {
      if (logic === 'combo') {
        const requiredSatisfied = requiredSet.every((s) => firedSignals.includes(s));
        const optionalSatisfied = optionalSet.length === 0 || optionalSet.some((s) => firedSignals.includes(s));
        return { allFired: requiredSatisfied && optionalSatisfied, firedSignals: [], reason: 'minimal' };
      }
      if (logic === 'all') {
        return { allFired: failedSignals.length === 0 && firedSignals.length === activeSignals.length, firedSignals: [], reason: 'minimal' };
      }
      return { allFired: firedSignals.length > 0, firedSignals: [], reason: 'minimal' };
    }

    let allFired = false;
    if (logic === 'any') {
      allFired = firedSignals.length > 0;
    } else if (logic === 'all') {
      allFired = failedSignals.length === 0;
    } else if (logic === 'combo') {
      const requiredSatisfied = requiredSet.every((s) => firedSignals.includes(s));
      const optionalSatisfied = optionalSet.length === 0 || optionalSet.some((s) => firedSignals.includes(s));
      allFired = requiredSatisfied && optionalSatisfied;
    }

    const erBlocked = Boolean(erFilterEval && !erFilterEval.passed);
    if (erBlocked) {
      allFired = false;
    }

    const baseReason = (!allFired && warmupReasons.length > 0 && failedSignals.every((f) => Boolean(details[f]?.insufficientData)))
      ? warmupReasons[0]
      : logic === 'combo'
        ? `Combo (${requiredSet.join(' AND ')} [Req] + ${optionalSet.join(' OR ')} [Opt]): ${firedSignals.length}/${activeSignals.length} fired`
        : `Signals fired: ${firedSignals.length}/${activeSignals.length}` +
          (firedSignals.length > 0 ? ` (${firedSignals.join(', ')})` : '') +
          (failedSignals.length > 0 ? `; Failed: ${failedSignals.join(', ')}` : '');

    const reason = erBlocked && erFilterEval?.detail
      ? `${baseReason}; ${erFilterEval.detail.description}`
      : baseReason;

    return { allFired, firedSignals, reason, details };
  }

  // --- Indicator delegates ---

  public calculateSMA(candles: any[], start: number, end: number, symbol?: string, interval?: string, period?: number): number {
    return calculateSMAHelper(this, candles, start, end, symbol, interval, period);
  }

  public calcEMAAt(candles: any[], index: number, period: number, interval: string, symbol?: string, metric?: string): { value: number; insufficientData: boolean } {
    return calculateEMAAtHelper(this, candles, index, period, interval, symbol, metric);
  }

  public calcEMA(candles: any[], period: number, interval: string, symbol?: string, metric?: string): { value: number; insufficientData: boolean } {
    return calculateEMAAtHelper(this, candles, candles.length - 1, period, interval, symbol, metric);
  }

  private calculateEMAAt(candles: any[], index: number, period: number, interval: string, symbol?: string, metric?: string): { value: number; insufficientData: boolean } {
    return calculateEMAAtHelper(this, candles, index, period, interval, symbol, metric);
  }

  private calculateEMA(candles: any[], period: number, interval: string, symbol?: string, metric?: string): { value: number; insufficientData: boolean } {
    return calculateEMAAtHelper(this, candles, candles.length - 1, period, interval, symbol, metric);
  }

  private calculateEMALastTwoAt(candles: any[], index: number, period: number, interval: string, symbol?: string): { values: [number, number]; insufficientData: boolean } | null {
    return calculateEMALastTwoAtHelper(this, candles, index, period, interval, symbol);
  }

  public calculateEMALastTwo(candles: any[], period: number, interval: string, symbol?: string): { values: [number, number]; insufficientData: boolean } | null {
    return calculateEMALastTwoAtHelper(this, candles, candles.length - 1, period, interval, symbol);
  }

  public calculateMACDLast(
    candles: Candle[],
    fastPeriod: number,
    slowPeriod: number,
    signalPeriod: number,
    symbol?: string,
    interval?: string,
    offsetFromEnd: number = 0,
  ): { macdLine: number; signalLine: number; histogram: number; insufficientData: boolean } {
    return calculateMACDLastHelper(this, candles, fastPeriod, slowPeriod, signalPeriod, symbol, interval, offsetFromEnd);
  }

  public calculateMACD(
    candles: Candle[],
    fastPeriod: number,
    slowPeriod: number,
    signalPeriod: number,
    symbol?: string,
    interval?: string,
  ): { macdLine: number[]; signalLine: number[]; histogram: number[]; insufficientData: boolean } {
    return calculateMACDHelper(this, candles, fastPeriod, slowPeriod, signalPeriod, symbol, interval);
  }

  public calculateSupertrend(
    candles: Candle[],
    period: number,
    multiplier: number,
    symbol?: string,
    interval?: string,
  ): { supertrend: number[]; direction: ('up' | 'down')[]; insufficientData: boolean } {
    return calculateSupertrendHelper(this, candles, period, multiplier, symbol, interval);
  }

  public getCachedEfficiencyRatio(
    symbol: string,
    interval: string,
    candles: Candle[],
    opts: { period: number; minThreshold: number; directional: boolean; mode: EfficiencyRatioMode },
    isBacktest: boolean,
  ): EfficiencyRatioResult {
    return getCachedEfficiencyRatioHelper(this, symbol, interval, candles, opts, isBacktest);
  }

  public getCachedNoiseBand(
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
  ): NoiseBandResult {
    return getCachedNoiseBandHelper(this, symbol, interval, candles, opts, isBacktest);
  }

  public getCachedRegimeResult<T>(
    kind: string,
    symbol: string,
    interval: string,
    candles: Candle[],
    paramTag: string,
    mode: 'completed' | 'live',
    isBacktest: boolean,
    computeFn: () => T,
  ): T {
    return getCachedRegimeResultHelper(this, kind, symbol, interval, candles, paramTag, mode, isBacktest, computeFn);
  }

  // --- Core & MACD & Filter signal delegates (preserving all public & private signatures) ---

  private momentumPctSignal(symbol: string, config: SessionConfig, interval: string, side?: 'LONG' | 'SHORT', purpose?: 'entry' | 'exit', passedCandles?: Candle[], minimal?: boolean, signalType: string = 'engulfing') {
    return momentumPctSignalHelper(this, symbol, config, interval, side, purpose, passedCandles, minimal, signalType);
  }

  private breakoutHlSignal(symbol: string, config: SessionConfig, interval: string, side?: 'LONG' | 'SHORT', purpose?: 'entry' | 'exit', passedCandles?: Candle[], minimal?: boolean) {
    return breakoutHlSignalHelper(this, symbol, config, interval, side, purpose, passedCandles, minimal);
  }

  private engulfingSignal(symbol: string, config: any, interval: string, side?: 'LONG' | 'SHORT', purpose?: 'entry' | 'exit', passedCandles?: Candle[], minimal?: boolean, signalType: string = 'engulfing') {
    return engulfingSignalHelper(this, symbol, config, interval, side, purpose, passedCandles, minimal, signalType);
  }

  private maSignal(symbol: string, config: any, interval: string, side?: 'LONG' | 'SHORT', purpose?: 'entry' | 'exit', passedCandles?: Candle[], minimal?: boolean) {
    return maSignalHelper(this, symbol, config, interval, side, purpose, passedCandles, minimal);
  }

  private emaSignal(symbol: string, config: any, interval: string, side?: 'LONG' | 'SHORT', purpose: 'entry' | 'exit' = 'entry', passedCandles?: Candle[], minimal?: boolean) {
    return emaSignalHelper(this, symbol, config, interval, side, purpose, passedCandles, minimal);
  }

  private emaDualSignal(symbol: string, config: any, interval: string, side?: 'LONG' | 'SHORT', purpose: 'entry' | 'exit' = 'entry', passedCandles?: Candle[], minimal?: boolean, signalType?: string) {
    return emaDualSignalHelper(this, symbol, config, interval, side, purpose, passedCandles, minimal, signalType);
  }

  private emaDualCrossSignal(symbol: string, config: any, interval: string, side?: 'LONG' | 'SHORT', purpose: 'entry' | 'exit' = 'entry', passedCandles?: Candle[], minimal?: boolean, signalType?: string) {
    return emaDualCrossSignalHelper(this, symbol, config, interval, side, purpose, passedCandles, minimal, signalType);
  }

  private emaDualCloseSignal(symbol: string, config: any, interval: string, side?: 'LONG' | 'SHORT', purpose: 'entry' | 'exit' = 'entry', passedCandles?: Candle[], minimal?: boolean, signalType?: string) {
    return emaDualCloseSignalHelper(this, symbol, config, interval, side, purpose, passedCandles, minimal, signalType);
  }

  private emaCloseSignal(symbol: string, config: any, interval: string, side?: 'LONG' | 'SHORT', purpose: 'entry' | 'exit' = 'entry', passedCandles?: Candle[], minimal?: boolean, signalType?: string) {
    return emaCloseSignalHelper(this, symbol, config, interval, side, purpose, passedCandles, minimal, signalType);
  }

  public resolvePullbackLimitConfig(params: any, config: any, signalType: string, baseType: string, defaultMode: MacdPullbackCountMode = 'zero_trough') {
    return resolvePullbackLimitConfigHelper(this, params, config, signalType, baseType, defaultMode);
  }

  public formatPullbackRejectionDescription(evalRes: MacdPullbackEvaluation): string {
    return formatPullbackRejectionDescriptionHelper(evalRes);
  }

  public buildPullbackFilterMeta(pullbackEval: MacdPullbackEvaluation | null) {
    return buildPullbackFilterMetaHelper(pullbackEval);
  }

  public evaluateMacdPullbackLimitAfterEmaDual(opts: Parameters<typeof evaluateMacdPullbackLimitAfterEmaDualHelper>[1]): MacdPullbackEvaluation | null {
    return evaluateMacdPullbackLimitAfterEmaDualHelper(this, opts);
  }

  private macdImpulseSignal(symbol: string, config: any, interval: string, side?: 'LONG' | 'SHORT', purpose?: 'entry' | 'exit', passedCandles?: Candle[], minimal?: boolean, signalType: string = 'macd_impulse') {
    return macdImpulseSignalHelper(this, symbol, config, interval, side, purpose, passedCandles, minimal, signalType);
  }

  private macdPbcSignal(symbol: string, config: any, interval: string, side?: 'LONG' | 'SHORT', purpose?: 'entry' | 'exit', passedCandles?: Candle[], minimal?: boolean, signalType: string = 'macd_pbc') {
    return macdPbcSignalHelper(this, symbol, config, interval, side, purpose, passedCandles, minimal, signalType);
  }

  public scoreMacdDivConvForSymbol(
    symbol: string,
    interval: string,
    opts: { mode?: MacdDivConvMode; pivotWindow?: number; fastPeriod?: number; slowPeriod?: number; signalPeriod?: number; preferredSide?: 'LONG' | 'SHORT' | 'BOTH'; candles?: Candle[] } = {},
  ): MacdPatternResult | null {
    return scoreMacdDivConvForSymbolHelper(this, symbol, interval, opts);
  }

  private macdDivergenceSignal(symbol: string, config: any, interval: string, side?: 'LONG' | 'SHORT', purpose?: 'entry' | 'exit', passedCandles?: Candle[], minimal?: boolean, signalType: string = 'macd_divergence') {
    return macdDivergenceSignalHelper(this, symbol, config, interval, side, purpose, passedCandles, minimal, signalType);
  }

  private macdFadeSignal(symbol: string, config: any, interval: string, side?: 'LONG' | 'SHORT', purpose?: 'entry' | 'exit', passedCandles?: Candle[], minimal?: boolean) {
    return macdFadeSignalHelper(this, symbol, config, interval, side, purpose, passedCandles, minimal);
  }

  public knifeCatchSignal(symbol: string, config: any, interval: string, side: 'LONG' | 'SHORT' = 'LONG', purpose: 'entry' | 'exit' = 'entry', candles?: Candle[], minimal = false, signalType = 'knife_catch') {
    return knifeCatchSignalHelper(this, symbol, config, interval, side, purpose, candles, minimal, signalType);
  }

  private supertrendSignal(symbol: string, config: any, interval: string, side?: 'LONG' | 'SHORT', purpose?: 'entry' | 'exit', passedCandles?: Candle[], minimal?: boolean, signalType?: string, trade?: any) {
    return supertrendSignalHelper(this, symbol, config, interval, side, purpose, passedCandles, minimal, signalType, trade);
  }

  public htfBreakoutSignal(symbol: string, config: any, interval: string, side: 'LONG' | 'SHORT' = 'LONG', purpose: 'entry' | 'exit' = 'entry', passedCandles?: Candle[], minimal = false, signalType = 'htf_breakout') {
    return htfBreakoutSignalHelper(this, symbol, config, interval, side, purpose, passedCandles, minimal, signalType);
  }

  triggerCandleExitSignal(symbol: string, config: SessionConfig, interval: string = '1h', side: 'LONG' | 'SHORT' = 'LONG', purpose: 'entry' | 'exit' = 'exit', candles?: Candle[], minimal: boolean = false, signalType: string = 'trigger_candle_exit', trade?: any) {
    return triggerCandleExitSignalHelper(this, symbol, config, interval, side, purpose, candles, minimal, signalType, trade);
  }

  private efficiencyRatioSignal(symbol: string, config: any, interval: string, side?: 'LONG' | 'SHORT', purpose: 'entry' | 'exit' = 'entry', passedCandles?: Candle[], minimal: boolean = false, signalType: string = 'efficiency_ratio') {
    return efficiencyRatioSignalHelper(this, symbol, config, interval, side, purpose, passedCandles, minimal, signalType);
  }

  private noiseBandSignal(symbol: string, config: any, interval: string, side?: 'LONG' | 'SHORT', purpose: 'entry' | 'exit' = 'entry', passedCandles?: Candle[], minimal: boolean = false, signalType: string = 'noise_band') {
    return noiseBandSignalHelper(this, symbol, config, interval, side, purpose, passedCandles, minimal, signalType);
  }

  private adxSignal(symbol: string, config: any, interval: string, side?: 'LONG' | 'SHORT', purpose: 'entry' | 'exit' = 'entry', passedCandles?: Candle[], minimal: boolean = false, signalType: string = 'adx') {
    return adxSignalHelper(this, symbol, config, interval, side, purpose, passedCandles, minimal, signalType);
  }

  private choppinessSignal(symbol: string, config: any, interval: string, side?: 'LONG' | 'SHORT', purpose: 'entry' | 'exit' = 'entry', passedCandles?: Candle[], minimal: boolean = false, signalType: string = 'choppiness') {
    return choppinessSignalHelper(this, symbol, config, interval, side, purpose, passedCandles, minimal, signalType);
  }

  private emaSlopeSignal(symbol: string, config: any, interval: string, side?: 'LONG' | 'SHORT', purpose: 'entry' | 'exit' = 'entry', passedCandles?: Candle[], minimal: boolean = false, signalType: string = 'ema_slope') {
    return emaSlopeSignalHelper(this, symbol, config, interval, side, purpose, passedCandles, minimal, signalType);
  }

  private atrPercentileSignal(symbol: string, config: any, interval: string, side?: 'LONG' | 'SHORT', purpose: 'entry' | 'exit' = 'entry', passedCandles?: Candle[], minimal: boolean = false, signalType: string = 'atr_percentile') {
    return atrPercentileSignalHelper(this, symbol, config, interval, side, purpose, passedCandles, minimal, signalType);
  }

  private relativeVolumeSignal(symbol: string, config: any, interval: string, side?: 'LONG' | 'SHORT', purpose: 'entry' | 'exit' = 'entry', passedCandles?: Candle[], minimal: boolean = false, signalType: string = 'relative_volume') {
    return relativeVolumeSignalHelper(this, symbol, config, interval, side, purpose, passedCandles, minimal, signalType);
  }

  private momentumPullbackSignal(symbol: string, config: any, interval: string, side?: 'LONG' | 'SHORT', purpose: 'entry' | 'exit' = 'entry', passedCandles?: Candle[], minimal: boolean = false, signalType: string = 'momentum_pullback') {
    return momentumPullbackSignalHelper(this, symbol, config, interval, side, purpose, passedCandles, minimal, signalType);
  }

  public vwapFilterSignal(symbol: string, config: SessionConfig, interval: string, direction?: 'LONG' | 'SHORT', purpose: 'entry' | 'exit' = 'entry', candlesOverride?: Candle[], minimal = false, signalType: string = 'vwap_filter') {
    return vwapFilterSignalHelper(this, symbol, config, interval, direction, purpose, candlesOverride, minimal, signalType);
  }

  public bnfDeviationSignal(symbol: string, config: any, interval: string, side: 'LONG' | 'SHORT' = 'LONG', purpose: 'entry' | 'exit' = 'entry', candlesOverride?: Candle[], minimal = false, signalType: string = 'bnf_deviation') {
    return bnfDeviationSignalHelper(this, symbol, config, interval, side, purpose, candlesOverride, minimal, signalType);
  }

  public bnfMaExitSignal(symbol: string, config: any, interval: string, side: 'LONG' | 'SHORT' = 'LONG', purpose: 'entry' | 'exit' = 'exit', candlesOverride?: Candle[], minimal = false, signalType: string = 'bnf_ma_exit') {
    return bnfMaExitSignalHelper(this, symbol, config, interval, side, purpose, candlesOverride, minimal, signalType);
  }

  public maCompressionSignal(symbol: string, config: any, interval: string, side: 'LONG' | 'SHORT' = 'LONG', purpose: 'entry' | 'exit' = 'entry', candlesOverride?: Candle[], minimal = false, signalType: string = 'ma_compression') {
    return maCompressionSignalHelper(this, symbol, config, interval, side, purpose, candlesOverride, minimal, signalType);
  }

  public pruneCaches(activeSymbols?: Set<string>) {
    this.caches.pruneCaches(activeSymbols);
  }

  public clearCaches() {
    this.caches.clearCaches();
  }

  public clearBacktestCaches() {
    this.caches.clearBacktestCaches();
  }
}
