import { SessionConfig } from '../models/SessionConfig';
import { SignalEngineContext } from './signal-engine.types';

export function resolveBaseSignalType(ctx: SignalEngineContext, signalType: string): string {
  if (ctx.signalHandlers[signalType]) return signalType;
  const lastUnderscore = signalType.lastIndexOf('_');
  if (lastUnderscore > 0) {
    const potentialBase = signalType.substring(0, lastUnderscore);
    if (ctx.signalHandlers[potentialBase]) {
      return potentialBase;
    }
  }
  return signalType;
}

export function resolveEffectiveSignalInterval(
  ctx: SignalEngineContext,
  config: SessionConfig,
  signalType: string,
  fallbackInterval: string,
): string {
  const baseType = ctx.resolveBaseSignalType(signalType);
  let tf = config.signal_timeframes?.[signalType] || config.signal_timeframes?.[baseType] || fallbackInterval;
  if (!tf || tf === 'default') tf = fallbackInterval;
  return tf;
}

export function getRequiredWarmup(ctx: SignalEngineContext, config: SessionConfig): number {
  if (
    (!config.enabled_signals || config.enabled_signals.length === 0) &&
    (!config.exit_signals || config.exit_signals.length === 0)
  ) {
    return 0;
  }

  const cached = ctx.caches.warmupCache.get(config);
  if (cached !== undefined) return cached;

  let maxReq = 0;
  const params: any = config.signal_params || {};

  const resolveParam = (sigType: string, bType: string, key: string, fallback: any) => {
    return ctx.resolveSignalParam(params, sigType, bType, key, fallback);
  };

  const processSignal = (signalType: string, purpose: 'entry' | 'exit') => {
    let baseType = signalType;
    const handler = ctx.signalHandlers[signalType];

    if (!handler) {
      const lastUnderscore = signalType.lastIndexOf('_');
      if (lastUnderscore > 0) {
        const potentialBase = signalType.substring(0, lastUnderscore);
        if (ctx.signalHandlers[potentialBase]) {
          baseType = potentialBase;
        }
      }
    }

    if (baseType === 'momentum_pct') {
      maxReq = Math.max(maxReq, (config.scan_lookback || 3) + 1);
    } else if (baseType === 'breakout_hl') {
      maxReq = Math.max(maxReq, (config.scan_lookback || 3) + 1);
    } else if (baseType === 'ma') {
      const periodVal = resolveParam(signalType, baseType, 'ma_period', '20');
      const period = parseInt(String(periodVal), 10);
      maxReq = Math.max(maxReq, period + 1);
    } else if (baseType === 'ema' || baseType === 'ema_cross' || baseType === 'ema_price_cross' || baseType === 'ema_close') {
      const exitPeriodVal = resolveParam(signalType, baseType, 'exit_ema_period', null);
      const entryPeriodVal = resolveParam(signalType, baseType, 'entry_ema_period', null);
      const basePeriodVal = resolveParam(signalType, baseType, 'ema_period', '12');

      const periodVal = purpose === 'exit'
        ? (exitPeriodVal || basePeriodVal)
        : (entryPeriodVal || basePeriodVal);
      const period = Math.max(parseInt(String(periodVal), 10) || 12, 1);

      maxReq = Math.max(maxReq, period * 2);
    } else if (baseType === 'ema_dual_cross' || baseType === 'ema_dual_close' || baseType === 'ema_dual') {
      const entryFastVal = resolveParam(signalType, baseType, 'entry_ema_fast', '9');
      const exitFastVal = resolveParam(signalType, baseType, 'exit_ema_fast', null) || resolveParam(signalType, baseType, 'entry_ema_fast', '9');
      const entrySlowVal = resolveParam(signalType, baseType, 'entry_ema_slow', '21');
      const exitSlowVal = resolveParam(signalType, baseType, 'exit_ema_slow', null) || resolveParam(signalType, baseType, 'entry_ema_slow', '21');

      const fast = Math.max(parseInt(String(purpose === 'exit' ? exitFastVal : entryFastVal), 10) || 9, 1);
      const slow = Math.max(parseInt(String(purpose === 'exit' ? exitSlowVal : entrySlowVal), 10) || 21, 1);

      maxReq = Math.max(maxReq, Math.max(fast, slow) * 2);

      const macdFilter = resolveParam(signalType, baseType, 'ema_dual_macd_filter', false);
      const pullbackLimit = purpose !== 'exit'
        ? ctx.resolvePullbackLimitConfig(params, config, signalType, baseType, 'zero_trough').maxPullbacks
        : 0;
      if (macdFilter === true || macdFilter === 'true' || pullbackLimit > 0) {
        const mFast = parseInt(String(resolveParam(signalType, baseType, 'macd_fast', '12')), 10);
        const mSlow = parseInt(String(resolveParam(signalType, baseType, 'macd_slow', '26')), 10);
        const mSig = parseInt(String(resolveParam(signalType, baseType, 'macd_signal', '9')), 10);
        maxReq = Math.max(maxReq, (Math.max(mFast, mSlow) + mSig) * 2);
      }
    } else if (baseType === 'engulfing') {
      const lookbackVal = resolveParam(signalType, baseType, 'engulfing_lookback', config.engulfing_lookback || '1');
      const lookback = parseInt(String(lookbackVal), 10);
      maxReq = Math.max(maxReq, lookback + 1);
    } else if (
      baseType === 'macd_impulse' ||
      baseType === 'macd_fade' ||
      baseType === 'macd_pbc' ||
      baseType === 'macd_divergence' ||
      baseType === 'macd_convergence'
    ) {
      const fastVal = resolveParam(signalType, baseType, 'macd_fast', '12');
      const slowVal = resolveParam(signalType, baseType, 'macd_slow', '26');
      const sigVal = resolveParam(signalType, baseType, 'macd_signal', '9');
      const emaVal = resolveParam(signalType, baseType, 'macd_pbc_trend_ema', '50');

      const fast = parseInt(String(fastVal), 10);
      const slow = parseInt(String(slowVal), 10);
      const signal = parseInt(String(sigVal), 10);
      const emaPeriod = parseInt(String(emaVal), 10);
      const macdBaseReq = (Math.max(fast, slow) + signal) * 2;
      maxReq = Math.max(
        maxReq,
        macdBaseReq,
        baseType === 'macd_pbc' ? emaPeriod * 2 : 0,
        baseType === 'macd_divergence' || baseType === 'macd_convergence' ? 60 : 0,
      );
    } else if (baseType === 'supertrend') {
      const periodVal = resolveParam(signalType, baseType, 'supertrend_period', '10');
      const period = parseInt(String(periodVal), 10);
      maxReq = Math.max(maxReq, period * 5);
    } else if (baseType === 'knife_catch') {
      const lookbackVal = resolveParam(signalType, baseType, 'knife_lookback', '3');
      const lookback = parseInt(String(lookbackVal), 10);
      maxReq = Math.max(maxReq, lookback + 1);
    } else if (baseType === 'htf_breakout' || baseType === 'prev_day_breakout') {
      const lookbackVal = resolveParam(signalType, baseType, 'htf_breakout_lookback', config.htf_breakout_lookback || 5);
      const lookback = parseInt(String(lookbackVal), 10) || 5;
      maxReq = Math.max(maxReq, lookback + 2);
    } else if (baseType === 'trigger_candle_exit' || baseType === 'entry_candle_boundary') {
      const nVal = resolveParam(signalType, baseType, 'trigger_candle_exit_n', 0);
      const n = parseInt(String(nVal), 10) || 0;
      maxReq = Math.max(maxReq, n + 2);
    } else if (baseType === 'efficiency_ratio') {
      const periodVal = resolveParam(signalType, baseType, 'er_period', 10);
      const period = Math.max(2, parseInt(String(periodVal), 10) || 10);
      maxReq = Math.max(maxReq, period + 2);
    } else if (baseType === 'noise_band') {
      const lookbackVal = resolveParam(signalType, baseType, 'noise_band_lookback', 14);
      const lookback = Math.max(3, parseInt(String(lookbackVal), 10) || 14);
      maxReq = Math.max(maxReq, lookback + 2);
    } else if (baseType === 'adx') {
      const p = Math.max(2, parseInt(String(resolveParam(signalType, baseType, 'adx_period', 14)), 10) || 14);
      maxReq = Math.max(maxReq, p * 2 + 2);
    } else if (baseType === 'choppiness') {
      const p = Math.max(2, parseInt(String(resolveParam(signalType, baseType, 'chop_period', 14)), 10) || 14);
      maxReq = Math.max(maxReq, p + 2);
    } else if (baseType === 'ema_slope') {
      const p = Math.max(2, parseInt(String(resolveParam(signalType, baseType, 'ema_slope_period', 50)), 10) || 50);
      const lb = Math.max(1, parseInt(String(resolveParam(signalType, baseType, 'ema_slope_lookback', 3)), 10) || 3);
      maxReq = Math.max(maxReq, p + lb + 2);
    } else if (baseType === 'atr_percentile') {
      const p = Math.max(2, parseInt(String(resolveParam(signalType, baseType, 'atr_pct_period', 14)), 10) || 14);
      const lb = Math.max(10, parseInt(String(resolveParam(signalType, baseType, 'atr_pct_lookback', 100)), 10) || 100);
      maxReq = Math.max(maxReq, p + Math.min(20, lb) + 2);
    } else if (baseType === 'relative_volume') {
      const p = Math.max(2, parseInt(String(resolveParam(signalType, baseType, 'rvol_period', 20)), 10) || 20);
      maxReq = Math.max(maxReq, p + 2);
    } else if (baseType === 'momentum_pullback') {
      const imp = Math.max(5, parseInt(String(resolveParam(signalType, baseType, 'mp_impulse_lookback', 20)), 10) || 20);
      const emaP = Math.max(5, parseInt(String(resolveParam(signalType, baseType, 'mp_ema_period', 20)), 10) || 20);
      const maxPb = Math.max(2, parseInt(String(resolveParam(signalType, baseType, 'mp_pullback_max_bars', 8)), 10) || 8);
      maxReq = Math.max(maxReq, Math.max(imp + maxPb + 3, emaP + 3));
    } else if (baseType === 'vwap_filter') {
      const anchor = String(resolveParam(signalType, baseType, 'vwap_anchor', 'utc_day'));
      const rp = Math.max(5, parseInt(String(resolveParam(signalType, baseType, 'vwap_rolling_period', 50)), 10) || 50);
      maxReq = Math.max(maxReq, anchor === 'rolling' ? Math.min(rp, 25) + 2 : 5);
    } else if (baseType === 'bnf_deviation' || baseType === 'bnf_ma_exit') {
      const p = Math.max(5, parseInt(String(resolveParam(signalType, baseType, 'bnf_ma_period', 25)), 10) || 25);
      maxReq = Math.max(maxReq, p + 2);
    } else if (baseType === 'ma_compression') {
      const slow = Math.max(10, parseInt(String(resolveParam(signalType, baseType, 'ma_comp_slow', 50)), 10) || 50);
      const box = Math.max(3, parseInt(String(resolveParam(signalType, baseType, 'ma_comp_box_bars', 10)), 10) || 10);
      maxReq = Math.max(maxReq, Math.max(slow + 5, box + 25));
    }
  };

  if (config.enabled_signals) {
    for (const signalType of config.enabled_signals) {
      processSignal(signalType, 'entry');
    }
  }

  if (config.exit_signals) {
    for (const signalType of config.exit_signals) {
      processSignal(signalType, 'exit');
    }
  }

  if (config.trigger_candle_exit_enabled) {
    processSignal('trigger_candle_exit', 'exit');
  }

  if ((config as any).er_filter_enabled) {
    const erFilterPeriod = Math.max(2, parseInt(String((config as any).er_filter_period ?? 10), 10) || 10);
    maxReq = Math.max(maxReq, erFilterPeriod + 2);
  }

  ctx.caches.warmupCache.set(config, maxReq);
  return maxReq;
}

export function getRequiredWarmupForSignal(
  ctx: SignalEngineContext,
  config: SessionConfig,
  signalType: string,
  purpose: 'entry' | 'exit' = 'entry',
): number {
  const baseType = ctx.resolveBaseSignalType(signalType);
  const params: any = config.signal_params || {};
  const resolveParam = (sigType: string, bType: string, key: string, fallback: any) => {
    return ctx.resolveSignalParam(params, sigType, bType, key, fallback);
  };

  if (baseType === 'momentum_pct' || baseType === 'breakout_hl') {
    return Math.max(config.scan_lookback || 3, 1) + 1;
  } else if (baseType === 'ma') {
    return parseInt(String(resolveParam(signalType, baseType, 'ma_period', '20')), 10) + 1;
  } else if (baseType === 'ema' || baseType === 'ema_cross' || baseType === 'ema_price_cross' || baseType === 'ema_close') {
    const exitPeriodVal = resolveParam(signalType, baseType, 'exit_ema_period', null);
    const entryPeriodVal = resolveParam(signalType, baseType, 'entry_ema_period', null);
    const basePeriodVal = resolveParam(signalType, baseType, 'ema_period', '12');
    const periodVal = purpose === 'exit'
      ? (exitPeriodVal || basePeriodVal)
      : (entryPeriodVal || basePeriodVal);
    return Math.max(parseInt(String(periodVal), 10) || 12, 1) * 2;
  } else if (baseType === 'ema_dual_cross' || baseType === 'ema_dual_close' || baseType === 'ema_dual') {
    const entryFastVal = resolveParam(signalType, baseType, 'entry_ema_fast', '9');
    const exitFastVal = resolveParam(signalType, baseType, 'exit_ema_fast', null) || resolveParam(signalType, baseType, 'entry_ema_fast', '9');
    const entrySlowVal = resolveParam(signalType, baseType, 'entry_ema_slow', '21');
    const exitSlowVal = resolveParam(signalType, baseType, 'exit_ema_slow', null) || resolveParam(signalType, baseType, 'entry_ema_slow', '21');
    const fast = Math.max(parseInt(String(purpose === 'exit' ? exitFastVal : entryFastVal), 10) || 9, 1);
    const slow = Math.max(parseInt(String(purpose === 'exit' ? exitSlowVal : entrySlowVal), 10) || 21, 1);
    let req = Math.max(fast, slow) * 2;
    const macdFilter = resolveParam(signalType, baseType, 'ema_dual_macd_filter', false);
    const pullbackLimit = purpose !== 'exit'
      ? ctx.resolvePullbackLimitConfig(params, config, signalType, baseType, 'zero_trough').maxPullbacks
      : 0;
    if (macdFilter === true || macdFilter === 'true' || pullbackLimit > 0) {
      const mFast = parseInt(String(resolveParam(signalType, baseType, 'macd_fast', '12')), 10);
      const mSlow = parseInt(String(resolveParam(signalType, baseType, 'macd_slow', '26')), 10);
      const mSig = parseInt(String(resolveParam(signalType, baseType, 'macd_signal', '9')), 10);
      req = Math.max(req, (Math.max(mFast, mSlow) + mSig) * 2);
    }
    return req;
  } else if (baseType === 'engulfing') {
    const lookback = parseInt(String(resolveParam(signalType, baseType, 'engulfing_lookback', config.engulfing_lookback || '1')), 10);
    return lookback + 1;
  } else if (
    baseType === 'macd_impulse' ||
    baseType === 'macd_fade' ||
    baseType === 'macd_pbc' ||
    baseType === 'macd_divergence' ||
    baseType === 'macd_convergence'
  ) {
    const fast = parseInt(String(resolveParam(signalType, baseType, 'macd_fast', '12')), 10);
    const slow = parseInt(String(resolveParam(signalType, baseType, 'macd_slow', '26')), 10);
    const signal = parseInt(String(resolveParam(signalType, baseType, 'macd_signal', '9')), 10);
    let req = (Math.max(fast, slow) + signal) * 2;
    if (baseType === 'macd_pbc') {
      const emaPeriod = parseInt(String(resolveParam(signalType, baseType, 'macd_pbc_trend_ema', '50')), 10);
      req = Math.max(req, emaPeriod * 2);
    } else if (baseType === 'macd_divergence' || baseType === 'macd_convergence') {
      req = Math.max(req, 60);
    }
    return req;
  } else if (baseType === 'supertrend') {
    return parseInt(String(resolveParam(signalType, baseType, 'supertrend_period', '10')), 10) * 5;
  } else if (baseType === 'knife_catch') {
    return parseInt(String(resolveParam(signalType, baseType, 'knife_lookback', '3')), 10) + 1;
  } else if (baseType === 'htf_breakout' || baseType === 'prev_day_breakout') {
    const lookback = parseInt(String(resolveParam(signalType, baseType, 'htf_breakout_lookback', config.htf_breakout_lookback ?? 1)), 10) || 1;
    return lookback + 1;
  } else if (baseType === 'trigger_candle_exit' || baseType === 'entry_candle_boundary') {
    const n = parseInt(String(resolveParam(signalType, baseType, 'trigger_candle_exit_n', 0)), 10) || 0;
    return n + 2;
  } else if (baseType === 'efficiency_ratio') {
    const period = Math.max(2, parseInt(String(resolveParam(signalType, baseType, 'er_period', 10)), 10) || 10);
    return period + 2;
  } else if (baseType === 'noise_band') {
    const lookback = Math.max(3, parseInt(String(resolveParam(signalType, baseType, 'noise_band_lookback', 14)), 10) || 14);
    return lookback + 2;
  } else if (baseType === 'adx') {
    const p = Math.max(2, parseInt(String(resolveParam(signalType, baseType, 'adx_period', 14)), 10) || 14);
    return p * 2 + 2;
  } else if (baseType === 'choppiness') {
    const p = Math.max(2, parseInt(String(resolveParam(signalType, baseType, 'chop_period', 14)), 10) || 14);
    return p + 2;
  } else if (baseType === 'ema_slope') {
    const p = Math.max(2, parseInt(String(resolveParam(signalType, baseType, 'ema_slope_period', 50)), 10) || 50);
    const lb = Math.max(1, parseInt(String(resolveParam(signalType, baseType, 'ema_slope_lookback', 3)), 10) || 3);
    return p + lb + 2;
  } else if (baseType === 'atr_percentile') {
    const p = Math.max(2, parseInt(String(resolveParam(signalType, baseType, 'atr_pct_period', 14)), 10) || 14);
    const lb = Math.max(10, parseInt(String(resolveParam(signalType, baseType, 'atr_pct_lookback', 100)), 10) || 100);
    return p + Math.min(20, lb) + 2;
  } else if (baseType === 'relative_volume') {
    const p = Math.max(2, parseInt(String(resolveParam(signalType, baseType, 'rvol_period', 20)), 10) || 20);
    return p + 2;
  } else if (baseType === 'momentum_pullback') {
    const imp = Math.max(5, parseInt(String(resolveParam(signalType, baseType, 'mp_impulse_lookback', 20)), 10) || 20);
    const emaP = Math.max(5, parseInt(String(resolveParam(signalType, baseType, 'mp_ema_period', 20)), 10) || 20);
    const maxPb = Math.max(2, parseInt(String(resolveParam(signalType, baseType, 'mp_pullback_max_bars', 8)), 10) || 8);
    return Math.max(imp + maxPb + 3, emaP + 3);
  } else if (baseType === 'vwap_filter') {
    const anchor = String(resolveParam(signalType, baseType, 'vwap_anchor', 'utc_day'));
    const rp = Math.max(5, parseInt(String(resolveParam(signalType, baseType, 'vwap_rolling_period', 50)), 10) || 50);
    return anchor === 'rolling' ? Math.min(rp, 25) + 2 : 5;
  } else if (baseType === 'bnf_deviation' || baseType === 'bnf_ma_exit') {
    const p = Math.max(5, parseInt(String(resolveParam(signalType, baseType, 'bnf_ma_period', 25)), 10) || 25);
    return p + 2;
  } else if (baseType === 'ma_compression') {
    const slow = Math.max(10, parseInt(String(resolveParam(signalType, baseType, 'ma_comp_slow', 50)), 10) || 50);
    const box = Math.max(3, parseInt(String(resolveParam(signalType, baseType, 'ma_comp_box_bars', 10)), 10) || 10);
    return Math.max(slow + 5, box + 25);
  }
  return Math.max((config.scan_lookback || 3) + 1, 2);
}

export function getRequiredWarmupForInterval(
  ctx: SignalEngineContext,
  config: SessionConfig,
  targetInterval: string,
  purpose: 'entry' | 'exit' = 'entry',
  activeSignalsOverride?: string[],
): number {
  const activeSignals = activeSignalsOverride || (purpose === 'exit'
    ? [
        ...(config.exit_signals || []),
        ...(config.trigger_candle_exit_enabled && !(config.exit_signals || []).includes('trigger_candle_exit') ? ['trigger_candle_exit'] : []),
      ]
    : (config.enabled_signals || []));

  let maxReq = 0;
  const params: any = config.signal_params || {};

  for (const signalType of activeSignals) {
    const baseType = ctx.resolveBaseSignalType(signalType);
    if (baseType === 'htf_breakout' || baseType === 'prev_day_breakout') {
      const refTf = String(
        ctx.resolveSignalParam(params, signalType, baseType, 'htf_breakout_ref_timeframe', (config as any).htf_breakout_ref_timeframe || '1d'),
      );
      const trigTfCfg = String(
        ctx.resolveSignalParam(params, signalType, baseType, 'htf_breakout_trigger_timeframe', (config as any).htf_breakout_trigger_timeframe || '1h'),
      );
      const effTrigTf = (!trigTfCfg || trigTfCfg === 'default') ? targetInterval : trigTfCfg;
      const mode = String(
        ctx.resolveSignalParam(params, signalType, baseType, 'htf_breakout_mode', (config as any).htf_breakout_mode || 'close_break'),
      );
      if (targetInterval === refTf) {
        const lookback = Math.max(1, parseInt(String(ctx.resolveSignalParam(params, signalType, baseType, 'htf_breakout_lookback', config.htf_breakout_lookback ?? 1)), 10) || 1);
        maxReq = Math.max(maxReq, lookback + 1);
      }
      if (targetInterval === effTrigTf) {
        maxReq = Math.max(maxReq, mode === 'closed_candle_confirm' ? 2 : 1);
      }
      continue;
    }

    const signalTf = ctx.resolveEffectiveSignalInterval(config, signalType, targetInterval);
    if (signalTf === targetInterval) {
      maxReq = Math.max(maxReq, getRequiredWarmupForSignal(ctx, config, signalType, purpose));
    }
  }

  if (purpose === 'entry' && (config as any).er_filter_enabled && targetInterval === (config.scan_interval || targetInterval)) {
    const erFilterPeriod = Math.max(2, parseInt(String((config as any).er_filter_period ?? 10), 10) || 10);
    maxReq = Math.max(maxReq, erFilterPeriod + 2);
  }

  return maxReq;
}
