import { Candle } from './kline_store.service';
import { roundTo } from '../lib/math';
import {
  detectMacdDivConvPattern,
  MacdDivConvMode,
  MacdPatternResult,
} from './macd_divergence';
import {
  MacdPullbackCountMode,
  MacdPullbackEvaluation,
  normalizeMacdPullbackMode,
  countMacdPullbacksSince,
  buildPullbackLimitGate,
  parseIntervalToMs,
} from './macd_pullback_limit';
import { findLatestEmaDualCrossCached } from './signal-engine.indicators';
import { SignalDetail, SignalEngineCaches, SignalEngineContext } from './signal-engine.types';

export function resolvePullbackLimitConfig(
  ctx: SignalEngineContext,
  params: any,
  config: any,
  signalType: string,
  baseType: string,
  defaultMode: MacdPullbackCountMode = 'zero_trough',
): { maxPullbacks: number; mode: MacdPullbackCountMode } {
  const isDiv = baseType === 'macd_divergence' || baseType === 'macd_convergence';
  const rawMax =
    ctx.resolveSignalParam(params, signalType, baseType, `${baseType}_max_pullbacks`, undefined) ??
    (isDiv ? ctx.resolveSignalParam(params, signalType, baseType, 'macd_div_max_pullbacks', undefined) : undefined) ??
    ctx.resolveSignalParam(params, signalType, baseType, 'macd_max_pullbacks_after_ema_dual', undefined) ??
    config?.[`${baseType}_max_pullbacks`] ??
    (isDiv ? config?.macd_div_max_pullbacks : undefined) ??
    config?.macd_max_pullbacks_after_ema_dual ??
    0;

  const parsedMax = parseInt(String(rawMax), 10);
  const maxPullbacks = Number.isFinite(parsedMax) ? Math.min(20, Math.max(0, parsedMax)) : 0;

  const rawMode =
    ctx.resolveSignalParam(params, signalType, baseType, `${baseType}_pullback_mode`, undefined) ??
    (isDiv ? ctx.resolveSignalParam(params, signalType, baseType, 'macd_div_pullback_mode', undefined) : undefined) ??
    ctx.resolveSignalParam(params, signalType, baseType, 'macd_pullback_count_mode', undefined) ??
    config?.[`${baseType}_pullback_mode`] ??
    (isDiv ? config?.macd_div_pullback_mode : undefined) ??
    config?.macd_pullback_count_mode;

  const mode = normalizeMacdPullbackMode(rawMode, defaultMode);
  return { maxPullbacks, mode };
}

export function formatPullbackRejectionDescription(evalRes: MacdPullbackEvaluation): string {
  const noun = evalRes.mode === 'slope_pullback' ? 'histogram slope pullbacks' : 'MACD zero-line troughs';
  return `Rejected: ${noun} after ${evalRes.anchorLabel} is #${evalRes.count} (Max: ${evalRes.maxPullbacks})`;
}

export function buildPullbackFilterMeta(pullbackEval: MacdPullbackEvaluation | null) {
  if (!pullbackEval) return {};
  return {
    pullback_count: pullbackEval.count,
    max_pullbacks: pullbackEval.maxPullbacks,
    pullback_mode: pullbackEval.mode,
    pullback_anchor: pullbackEval.anchorLabel,
    exact_cross_found: pullbackEval.exactCrossFound,
    ...(pullbackEval.searchingCross ? { searching_cross: true } : {}),
    ...(pullbackEval.historyExhausted ? { history_exhausted: true } : {}),
    ...(pullbackEval.historyBarsChecked ? { history_bars_checked: pullbackEval.historyBarsChecked } : {}),
  };
}

export function evaluateMacdPullbackLimitAfterEmaDual(
  ctx: SignalEngineContext,
  opts: {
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
  },
): MacdPullbackEvaluation | null {
  const {
    symbol,
    config,
    interval,
    candles,
    histogram,
    fastPeriod = 12,
    slowPeriod,
    signalPeriod,
    side,
    purpose,
    signalType,
    baseType,
    endBarIdx,
    defaultMode = 'zero_trough',
    selfEmaDual,
    allowHistoryFetch = true,
  } = opts;

  if (purpose === 'exit' || (side !== 'LONG' && side !== 'SHORT')) {
    return null;
  }

  const params = config?.signal_params || {};
  const { maxPullbacks, mode } = resolvePullbackLimitConfig(
    ctx,
    params,
    config,
    signalType,
    baseType,
    defaultMode,
  );

  if (maxPullbacks <= 0) {
    return null;
  }

  const btCandlesByInterval: Map<string, Candle[]> | undefined = (config as any)?._bt_candles_by_interval;
  const isBacktest = symbol.startsWith('__bt__:') || Boolean(btCandlesByInterval);
  const historyProvider = !isBacktest ? ctx.extendedHistoryProvider : null;
  const shouldFetchHistory = allowHistoryFetch && !(config as any)?._skip_history_backfill;
  const stitchCandles = (tf: string, base: Candle[]): Candle[] =>
    historyProvider ? historyProvider.getStitchedCandles(symbol, tf, base) : base;

  let anchorAligned = false;
  let anchorFound = false;
  let exactCrossFound = false;
  let searchingCross = false;
  let historyExhausted = false;
  let historyBarsChecked = candles.length;
  let anchorStartTime: number | undefined;
  let anchorCrossTime: number | undefined;
  let anchorLabel = 'EMA Dual';
  let bestEmaTf: string | undefined;
  let bestEmaCandles: Candle[] | undefined;

  if (selfEmaDual) {
    const emaFullCandles = stitchCandles(interval, candles);
    historyBarsChecked = emaFullCandles.length;
    const anchor = findLatestEmaDualCrossCached(
      ctx,
      symbol,
      interval,
      emaFullCandles,
      selfEmaDual.fastPeriod,
      selfEmaDual.slowPeriod,
      side,
      selfEmaDual.useClosedOnly,
    );
    anchorLabel = `EMA(${selfEmaDual.fastPeriod}/${selfEmaDual.slowPeriod}) ${interval}`;
    anchorAligned = anchor.aligned;
    anchorFound = anchor.crossFound;
    exactCrossFound = anchor.exactCrossFound;
    anchorCrossTime = anchor.crossTime;
    bestEmaTf = interval;
    bestEmaCandles = emaFullCandles;
    if (anchor.crossTime !== undefined) {
      anchorStartTime = selfEmaDual.useClosedOnly
        ? anchor.crossTime + parseIntervalToMs(interval)
        : anchor.crossTime;
    }
  } else {
    const enabledSignals: string[] = Array.isArray(config?.enabled_signals) ? config.enabled_signals : [];
    const emaDualCandidates = enabledSignals.filter((sig) => {
      const b = ctx.resolveBaseSignalType(sig);
      return b === 'ema_dual' || b === 'ema_dual_close' || b === 'ema_dual_cross';
    });

    if (emaDualCandidates.length > 0) {
      let bestAligned: {
        startTime: number;
        crossTime: number;
        exactCrossFound: boolean;
        emaTf: string;
        emaCandles: Candle[];
        label: string;
      } | null = null;
      let firstLabel = 'EMA Dual';

      for (let cIdx = 0; cIdx < emaDualCandidates.length; cIdx++) {
        const emaSig = emaDualCandidates[cIdx];
        const emaBase = ctx.resolveBaseSignalType(emaSig);
        const useClosedOnly = emaBase === 'ema_dual_close';
        const emaFastVal = ctx.resolveSignalParam(
          params,
          emaSig,
          emaBase,
          'entry_ema_fast',
          ctx.resolveSignalParam(params, emaSig, emaBase, 'exit_ema_fast', '9'),
        );
        const emaSlowVal = ctx.resolveSignalParam(
          params,
          emaSig,
          emaBase,
          'entry_ema_slow',
          ctx.resolveSignalParam(params, emaSig, emaBase, 'exit_ema_slow', '21'),
        );
        const emaFast = parseInt(String(emaFastVal || '9'), 10) || 9;
        const emaSlow = parseInt(String(emaSlowVal || '21'), 10) || 21;

        let emaTf =
          config?.signal_timeframes?.[emaSig] ||
          config?.signal_timeframes?.[emaBase] ||
          config?.interval ||
          interval;
        if (!emaTf || emaTf === 'default') {
          emaTf = config?.interval || interval;
        }

        const label = `EMA(${emaFast}/${emaSlow}) ${emaTf}`;
        if (cIdx === 0) firstLabel = label;

        const baseEmaCandles =
          emaTf === interval
            ? candles
            : btCandlesByInterval
              ? btCandlesByInterval.get(emaTf) || []
              : ctx.klineStore.getRawCandles(symbol, emaTf);
        const emaCandles = btCandlesByInterval ? baseEmaCandles : stitchCandles(emaTf, baseEmaCandles);
        historyBarsChecked = Math.max(historyBarsChecked, emaCandles.length);

        if (!emaCandles || emaCandles.length < Math.max(emaFast, emaSlow) + (useClosedOnly ? 2 : 1)) {
          continue;
        }

        const anchor = findLatestEmaDualCrossCached(
          ctx,
          symbol,
          emaTf,
          emaCandles,
          emaFast,
          emaSlow,
          side,
          useClosedOnly,
        );
        if (anchor.aligned && anchor.crossFound && anchor.crossTime !== undefined) {
          const effectiveStart = useClosedOnly
            ? anchor.crossTime + parseIntervalToMs(emaTf)
            : anchor.crossTime;
          if (!bestAligned || effectiveStart > bestAligned.startTime) {
            bestAligned = {
              startTime: effectiveStart,
              crossTime: anchor.crossTime,
              exactCrossFound: anchor.exactCrossFound,
              emaTf,
              emaCandles,
              label,
            };
          }
        }
      }

      if (bestAligned) {
        anchorAligned = true;
        anchorFound = true;
        exactCrossFound = bestAligned.exactCrossFound;
        anchorStartTime = bestAligned.startTime;
        anchorCrossTime = bestAligned.crossTime;
        anchorLabel = bestAligned.label;
        bestEmaTf = bestAligned.emaTf;
        bestEmaCandles = bestAligned.emaCandles;
      } else {
        anchorAligned = false;
        anchorFound = false;
        exactCrossFound = false;
        anchorLabel = firstLabel;
      }
    } else {
      const fallbackFast = parseInt(String(params.entry_ema_fast ?? params.exit_ema_fast ?? '9'), 10) || 9;
      const fallbackSlow = parseInt(String(params.entry_ema_slow ?? params.exit_ema_slow ?? '21'), 10) || 21;
      anchorLabel = `EMA(${fallbackFast}/${fallbackSlow}) ${interval}`;
      const emaFullCandles = stitchCandles(interval, candles);
      historyBarsChecked = Math.max(historyBarsChecked, emaFullCandles.length);
      const anchor = findLatestEmaDualCrossCached(
        ctx,
        symbol,
        interval,
        emaFullCandles,
        fallbackFast,
        fallbackSlow,
        side,
        false,
      );
      anchorAligned = anchor.aligned;
      anchorFound = anchor.crossFound;
      exactCrossFound = anchor.exactCrossFound;
      anchorCrossTime = anchor.crossTime;
      anchorStartTime = anchor.crossTime;
      bestEmaTf = interval;
      bestEmaCandles = emaFullCandles;
    }
  }

  let count = 0;
  let exceeded = false;
  if (anchorAligned && anchorFound && anchorStartTime !== undefined) {
    const macdFullCandles = stitchCandles(interval, candles);
    historyBarsChecked = Math.max(historyBarsChecked, macdFullCandles.length);

    let evalCandles = macdFullCandles;
    let evalHistogram = histogram;
    let evalEndBarIdx = endBarIdx;

    if (macdFullCandles.length > candles.length) {
      const safeFast = Math.max(1, Math.floor(fastPeriod || 12));
      const extMacd = ctx.calculateMACD(
        macdFullCandles,
        safeFast,
        slowPeriod,
        signalPeriod,
        symbol,
        interval,
      );
      if (!extMacd.insufficientData && extMacd.histogram.length === macdFullCandles.length) {
        evalHistogram = extMacd.histogram;
        if (endBarIdx !== undefined) {
          const offsetFromEnd = Math.max(0, histogram.length - 1 - endBarIdx);
          evalEndBarIdx = Math.max(0, evalHistogram.length - 1 - offsetFromEnd);
        }
      } else {
        evalCandles = candles;
      }
    }

    const macdStartIdx = Math.max(0, slowPeriod + signalPeriod - 1);
    count = countMacdPullbacksSince(
      evalCandles,
      evalHistogram,
      macdStartIdx,
      anchorStartTime,
      side,
      mode,
      evalEndBarIdx,
    );
    exceeded = count > maxPullbacks;

    if (!exceeded && historyProvider && shouldFetchHistory) {
      let triggeredEmaOnSameTf = false;
      if (!exactCrossFound && bestEmaTf && bestEmaCandles && bestEmaCandles.length > 0) {
        const reqEma = historyProvider.requestHistoryBackfill(symbol, bestEmaTf, {
          earliestLoadedTime: bestEmaCandles[0]?.time,
          currentCount: bestEmaCandles.length,
          maxPullbacks,
        });
        if (reqEma.pending) searchingCross = true;
        if (reqEma.exhausted) historyExhausted = true;
        if (bestEmaTf === interval) triggeredEmaOnSameTf = true;
      }

      const macdStepMs = parseIntervalToMs(interval);
      const macdWarmupBars = Math.max(slowPeriod + signalPeriod + 15, 50);
      const requiredMacdStartTime = anchorStartTime - macdWarmupBars * macdStepMs;
      const earliestMacdTime = evalCandles[0]?.time;
      if (
        !triggeredEmaOnSameTf &&
        earliestMacdTime !== undefined &&
        earliestMacdTime > requiredMacdStartTime
      ) {
        const reqMacd = historyProvider.requestHistoryBackfill(symbol, interval, {
          earliestLoadedTime: earliestMacdTime,
          targetStartTime: requiredMacdStartTime,
          currentCount: evalCandles.length,
          maxPullbacks,
        });
        if (reqMacd.pending) searchingCross = true;
        if (reqMacd.exhausted) historyExhausted = true;
      }
    }
  }

  const gate = buildPullbackLimitGate({
    mode,
    maxPullbacks,
    count,
    exceeded,
    anchorAligned,
    anchorFound,
    exactCrossFound,
    searchingCross,
    anchorLabel,
  });

  return {
    enabled: true,
    mode,
    maxPullbacks,
    count,
    exceeded,
    anchorFound,
    anchorAligned,
    exactCrossFound,
    searchingCross,
    historyExhausted,
    historyBarsChecked,
    anchorLabel,
    anchorCrossTime,
    gate,
  };
}

export function macdImpulseSignal(
  ctx: SignalEngineContext,
  symbol: string,
  config: any,
  interval: string,
  side?: 'LONG' | 'SHORT',
  purpose?: 'entry' | 'exit',
  passedCandles?: Candle[],
  minimal?: boolean,
  signalType: string = 'macd_impulse',
): boolean | SignalDetail {
  try {
    const params = config.signal_params || {};
    const fastPeriod = parseInt(String(ctx.resolveSignalParam(params, signalType, 'macd_impulse', 'macd_fast', '12')), 10) || 12;
    const slowPeriod = parseInt(String(ctx.resolveSignalParam(params, signalType, 'macd_impulse', 'macd_slow', '26')), 10) || 26;
    const signalPeriod = parseInt(String(ctx.resolveSignalParam(params, signalType, 'macd_impulse', 'macd_signal', '9')), 10) || 9;
    const strictExpansionVal = ctx.resolveSignalParam(params, signalType, 'macd_impulse', 'macd_strict_expansion', true);
    const strictExpansion = strictExpansionVal === true || strictExpansionVal === 'true';
    const rawMaxEntryCandle = Math.min(2, Math.max(1, parseInt(String(
      ctx.resolveSignalParam(params, signalType, 'macd_impulse', 'macd_impulse_max_entry_candle', 2),
    ), 10) || 2));
    const secondCandleEngulfRaw = String(
      ctx.resolveSignalParam(
        params,
        signalType,
        'macd_impulse',
        'macd_impulse_second_candle_engulf',
        config.macd_impulse_second_candle_engulf ?? 'off',
      ) ?? 'off',
    ).trim().toLowerCase();
    const secondCandleEngulf: 'off' | 'body' | 'range' | 'close_range' =
      purpose === 'exit'
        ? 'off'
        : secondCandleEngulfRaw === 'body' ||
            secondCandleEngulfRaw === 'range' ||
            secondCandleEngulfRaw === 'close_range'
          ? secondCandleEngulfRaw
          : 'off';
    const firstCandleEngulfOppVal = ctx.resolveSignalParam(
      params,
      signalType,
      'macd_impulse',
      'macd_impulse_first_candle_engulf_opposite',
      config.macd_impulse_first_candle_engulf_opposite ?? false,
    );
    const firstCandleEngulfAnyVal = ctx.resolveSignalParam(
      params,
      signalType,
      'macd_impulse',
      'macd_impulse_first_candle_engulf_any',
      config.macd_impulse_first_candle_engulf_any ?? false,
    );
    const allowFirstCandleEngulfAny =
      secondCandleEngulf !== 'off' &&
      (firstCandleEngulfAnyVal === true || firstCandleEngulfAnyVal === 'true');
    const allowFirstCandleEngulfOpposite =
      secondCandleEngulf !== 'off' &&
      (firstCandleEngulfOppVal === true || firstCandleEngulfOppVal === 'true');
    const maxEntryCandle = secondCandleEngulf !== 'off' ? Math.max(2, rawMaxEntryCandle) : rawMaxEntryCandle;
    const engulfModeLabel =
      secondCandleEngulf === 'body'
        ? 'Body'
        : secondCandleEngulf === 'range'
          ? 'Full Range'
          : secondCandleEngulf === 'close_range'
            ? 'Close > 1st H/L'
            : 'Off';

    const maxPeriod = Math.max(fastPeriod, slowPeriod) + signalPeriod;
    const candles = passedCandles || ctx.klineStore.getRawCandles(symbol, interval);

    if (candles.length < maxPeriod + 5) {
      return {
        fired: false,
        value: 0,
        threshold: 0,
        unit: '',
        metric: 'MACD Impulse',
        description: 'Insufficient candle data',
        insufficientData: true,
      };
    }

    const { histogram, insufficientData } = ctx.calculateMACD(
      candles,
      fastPeriod,
      slowPeriod,
      signalPeriod,
      symbol,
      interval,
    );

    if (histogram.length < 5) {
      return {
        fired: false,
        value: 0,
        threshold: 0,
        unit: '',
        metric: 'MACD Impulse',
        description: 'No histogram generated',
        insufficientData: true,
      };
    }

    const currHist = histogram[histogram.length - 1];
    const prevHist = histogram[histogram.length - 2] ?? 0;
    const recentHist = histogram.slice(-6).map((v) => roundTo(v, 8));

    const pullbackEval = ctx.evaluateMacdPullbackLimitAfterEmaDual({
      symbol,
      config,
      interval,
      candles,
      histogram,
      fastPeriod,
      slowPeriod,
      signalPeriod,
      side,
      purpose,
      signalType,
      baseType: 'macd_impulse',
      defaultMode: 'zero_trough',
    });
    const pullbackMeta = ctx.buildPullbackFilterMeta(pullbackEval);

    let fired = false;
    let count = 0;
    let description = '';
    let rejected = false;
    let strictExpansionPassed = !strictExpansion;
    let strictRefHist = prevHist;
    let secondEngulfPassed = secondCandleEngulf === 'off';
    let firstCandleEngulfPassed = false;
    let secondEngulfRef: Record<string, any> | null = null;

    const isOppositeCandle = (c: Candle, tradeSide: 'LONG' | 'SHORT'): boolean =>
      tradeSide === 'LONG' ? c.close < c.open : c.close > c.open;

    const evaluateSecondCandleEngulf = (c1: Candle, c2: Candle, tradeSide: 'LONG' | 'SHORT'): boolean => {
      const c1BodyLow = Math.min(c1.open, c1.close);
      const c1BodyHigh = Math.max(c1.open, c1.close);
      const c2BodyLow = Math.min(c2.open, c2.close);
      const c2BodyHigh = Math.max(c2.open, c2.close);
      if (tradeSide === 'LONG') {
        if (secondCandleEngulf === 'body') {
          return c2.close > c2.open && c2BodyLow <= c1BodyLow && c2BodyHigh > c1BodyHigh;
        }
        if (secondCandleEngulf === 'range') {
          return c2.close > c2.open && c2.low < c1.low && c2.high > c1.high;
        }
        if (secondCandleEngulf === 'close_range') {
          return c2.close > c1.high;
        }
      } else {
        if (secondCandleEngulf === 'body') {
          return c2.close < c2.open && c2BodyHigh >= c1BodyHigh && c2BodyLow < c1BodyLow;
        }
        if (secondCandleEngulf === 'range') {
          return c2.close < c2.open && c2.high > c1.high && c2.low < c1.low;
        }
        if (secondCandleEngulf === 'close_range') {
          return c2.close < c1.low;
        }
      }
      return true;
    };

    const buildSecondEngulfRef = (
      refCandle: Candle,
      liveCandle: Candle | null,
      tradeSide: 'LONG' | 'SHORT',
      refSource: 'c1' | 'c0_opposite' | 'c0_any' = 'c1',
    ) => {
      const refBodyLow = Math.min(refCandle.open, refCandle.close);
      const refBodyHigh = Math.max(refCandle.open, refCandle.close);
      return {
        mode: secondCandleEngulf,
        side: tradeSide,
        ref_source: refSource,
        c1_time: (refCandle as any).openTime ?? (refCandle as any).time ?? null,
        c1_open: refCandle.open,
        c1_high: refCandle.high,
        c1_low: refCandle.low,
        c1_close: refCandle.close,
        c1_body_low: refBodyLow,
        c1_body_high: refBodyHigh,
        target_high: secondCandleEngulf === 'body' ? refBodyHigh : refCandle.high,
        target_low: secondCandleEngulf === 'body' ? refBodyLow : refCandle.low,
        live_open: liveCandle ? liveCandle.open : refCandle.open,
        live_high: liveCandle ? liveCandle.high : refCandle.high,
        live_low: liveCandle ? liveCandle.low : refCandle.low,
        live_close: liveCandle ? liveCandle.close : refCandle.close,
      };
    };

    if (side === 'LONG') {
      if (currHist <= 0) {
        if (minimal) return false;
        const earlyRejected = Boolean(pullbackEval?.exceeded);
        return {
          fired: false,
          rejected: earlyRejected,
          status: earlyRejected ? 'blocked' : 'approaching',
          value: 0,
          threshold: 1,
          unit: 'bars',
          metric: 'MACD Impulse',
          description: earlyRejected && pullbackEval
            ? formatPullbackRejectionDescription(pullbackEval)
            : `Histogram is not bullish (Green) | Value: ${roundTo(currHist, 8)}`,
          macd_filter: {
            enabled: true,
            mode: 'macd_impulse',
            fast: fastPeriod,
            slow: slowPeriod,
            signal: signalPeriod,
            histogram: roundTo(currHist, 8),
            prev_histogram: roundTo(prevHist, 8),
            recent_hist: recentHist,
            bar_count: 0,
            max_entry_candle: maxEntryCandle,
            strict_expansion: strictExpansion,
            ...(secondCandleEngulf !== 'off'
              ? {
                  second_candle_engulf: secondCandleEngulf,
                  second_candle_engulf_passed: false,
                  second_candle_engulf_armed: false,
                  first_candle_engulf_opposite: allowFirstCandleEngulfOpposite,
                  first_candle_engulf_any: allowFirstCandleEngulfAny,
                  first_candle_engulf_passed: false,
                }
              : {}),
            aligned: false,
            rejected: earlyRejected,
            expected_sign: 'positive',
            expected_label: 'Green (+Hist)',
            ...pullbackMeta,
            gates: [
              {
                key: 'hist_color',
                label: 'Hist > 0 (Green)',
                passed: false,
                value: `${currHist >= 0 ? '+' : ''}${roundTo(currHist, 6)}`,
              },
              {
                key: 'bar_window',
                label: `Window (1–${maxEntryCandle} bars)`,
                passed: false,
                value: `0 / ${maxEntryCandle} bars`,
              },
              ...(strictExpansion
                ? [
                    {
                      key: 'strict_expansion',
                      label: 'Strict Expansion',
                      passed: false,
                      value: 'Awaiting +Hist',
                    },
                  ]
                : []),
              ...(secondCandleEngulf !== 'off'
                ? [
                    {
                      key: 'second_candle_engulf',
                      label: `2nd Engulf (${engulfModeLabel})`,
                      passed: false,
                      armed: false,
                      value: 'Awaiting +Hist',
                    },
                  ]
                : []),
              ...(pullbackEval ? [pullbackEval.gate] : []),
            ],
          },
        };
      }

      let idx = histogram.length - 1;
      while (idx >= 0 && histogram[idx] > 0) {
        count++;
        idx--;
      }

      if (count >= 1 && count <= maxEntryCandle) {
        fired = true;
        description = `MACD Impulse Green #${count}`;

        if (secondCandleEngulf !== 'off') {
          if (count === 1) {
            const c0 = candles.length >= 2 ? candles[candles.length - 2] : null;
            const c1 = candles[candles.length - 1];
            const isC0Opposite = Boolean(c0 && isOppositeCandle(c0, 'LONG'));
            const canTryFirst = Boolean(
              c0 && c1 && (allowFirstCandleEngulfAny || (allowFirstCandleEngulfOpposite && isC0Opposite)),
            );
            const firstRefSource: 'c0_opposite' | 'c0_any' = isC0Opposite ? 'c0_opposite' : 'c0_any';
            if (canTryFirst && evaluateSecondCandleEngulf(c0!, c1, 'LONG')) {
              firstCandleEngulfPassed = true;
              secondEngulfPassed = true;
              secondEngulfRef = buildSecondEngulfRef(c0!, c1, 'LONG', firstRefSource);
              fired = true;
              rejected = false;
              description = isC0Opposite
                ? `MACD Impulse Green #1 engulfed opposite prev candle (${engulfModeLabel})`
                : `MACD Impulse Green #1 engulfed prev candle (any dir, ${engulfModeLabel})`;
            } else {
              secondEngulfRef = canTryFirst
                ? buildSecondEngulfRef(c0!, c1, 'LONG', firstRefSource)
                : (c1 ? buildSecondEngulfRef(c1, null, 'LONG', 'c1') : null);
              secondEngulfPassed = false;
              fired = false;
              rejected = false;
              description = canTryFirst
                ? (allowFirstCandleEngulfAny && !isC0Opposite
                    ? `MACD Impulse Green #1 armed — waiting for candle #2 or #1 engulf of prev candle (${engulfModeLabel})`
                    : `MACD Impulse Green #1 armed — waiting for candle #2 or #1 engulf of opposite prev candle (${engulfModeLabel})`)
                : `MACD Impulse Green #1 armed — waiting for candle #2 to engulf (${engulfModeLabel})`;
            }
          } else if (count === 2) {
            const c1 = candles[candles.length - 2];
            const c2 = candles[candles.length - 1];
            secondEngulfRef = c1 ? buildSecondEngulfRef(c1, c2 || null, 'LONG', 'c1') : null;
            secondEngulfPassed = Boolean(c1 && c2 && evaluateSecondCandleEngulf(c1, c2, 'LONG'));
            if (!secondEngulfPassed) {
              fired = false;
              rejected = false;
              description = `MACD Impulse Green #2 waiting to engulf candle #1 (${engulfModeLabel})`;
            } else {
              description = `MACD Impulse Green #2 engulfed candle #1 (${engulfModeLabel})`;
            }
          }
        }

        if (strictExpansion && !(secondCandleEngulf !== 'off' && count === 1 && !firstCandleEngulfPassed)) {
          if (count === 1) {
            const prevRed = idx >= 0 ? histogram[idx] : 0;
            strictRefHist = prevRed;
            strictExpansionPassed = currHist > Math.abs(prevRed);
            if (!strictExpansionPassed) {
              fired = false;
              rejected = true;
              description = `Rejected: Green #1 (${roundTo(currHist, 8)}) is not strictly expanding over previous Red (${roundTo(prevRed, 8)})`;
            }
          } else {
            const prevGreen = histogram[histogram.length - 2];
            strictRefHist = prevGreen;
            strictExpansionPassed = currHist > prevGreen;
            if (!strictExpansionPassed) {
              fired = false;
              rejected = true;
              description = `Rejected: Green #2 (${roundTo(currHist, 8)}) is not expanding over Green #1 (${roundTo(prevGreen, 8)})`;
            }
          }
        }
      } else {
        fired = false;
        rejected = count > maxEntryCandle;
        description = `Rejected: Green bar count is ${count} (Entry Window: 1-${maxEntryCandle})`;
      }
    } else if (side === 'SHORT') {
      if (currHist >= 0) {
        if (minimal) return false;
        const earlyRejected = Boolean(pullbackEval?.exceeded);
        return {
          fired: false,
          rejected: earlyRejected,
          status: earlyRejected ? 'blocked' : 'approaching',
          value: 0,
          threshold: 1,
          unit: 'bars',
          metric: 'MACD Impulse',
          description: earlyRejected && pullbackEval
            ? formatPullbackRejectionDescription(pullbackEval)
            : `Histogram is not bearish (Red) | Value: ${roundTo(currHist, 8)}`,
          macd_filter: {
            enabled: true,
            mode: 'macd_impulse',
            fast: fastPeriod,
            slow: slowPeriod,
            signal: signalPeriod,
            histogram: roundTo(currHist, 8),
            prev_histogram: roundTo(prevHist, 8),
            recent_hist: recentHist,
            bar_count: 0,
            max_entry_candle: maxEntryCandle,
            strict_expansion: strictExpansion,
            ...(secondCandleEngulf !== 'off'
              ? {
                  second_candle_engulf: secondCandleEngulf,
                  second_candle_engulf_passed: false,
                  second_candle_engulf_armed: false,
                  first_candle_engulf_opposite: allowFirstCandleEngulfOpposite,
                  first_candle_engulf_any: allowFirstCandleEngulfAny,
                  first_candle_engulf_passed: false,
                }
              : {}),
            aligned: false,
            rejected: earlyRejected,
            expected_sign: 'negative',
            expected_label: 'Red (-Hist)',
            ...pullbackMeta,
            gates: [
              {
                key: 'hist_color',
                label: 'Hist < 0 (Red)',
                passed: false,
                value: `${currHist >= 0 ? '+' : ''}${roundTo(currHist, 6)}`,
              },
              {
                key: 'bar_window',
                label: `Window (1–${maxEntryCandle} bars)`,
                passed: false,
                value: `0 / ${maxEntryCandle} bars`,
              },
              ...(strictExpansion
                ? [
                    {
                      key: 'strict_expansion',
                      label: 'Strict Expansion',
                      passed: false,
                      value: 'Awaiting -Hist',
                    },
                  ]
                : []),
              ...(secondCandleEngulf !== 'off'
                ? [
                    {
                      key: 'second_candle_engulf',
                      label: `2nd Engulf (${engulfModeLabel})`,
                      passed: false,
                      armed: false,
                      value: 'Awaiting -Hist',
                    },
                  ]
                : []),
              ...(pullbackEval ? [pullbackEval.gate] : []),
            ],
          },
        };
      }

      let idx = histogram.length - 1;
      while (idx >= 0 && histogram[idx] < 0) {
        count++;
        idx--;
      }

      if (count >= 1 && count <= maxEntryCandle) {
        fired = true;
        description = `MACD Impulse Red #${count}`;

        if (secondCandleEngulf !== 'off') {
          if (count === 1) {
            const c0 = candles.length >= 2 ? candles[candles.length - 2] : null;
            const c1 = candles[candles.length - 1];
            const isC0Opposite = Boolean(c0 && isOppositeCandle(c0, 'SHORT'));
            const canTryFirst = Boolean(
              c0 && c1 && (allowFirstCandleEngulfAny || (allowFirstCandleEngulfOpposite && isC0Opposite)),
            );
            const firstRefSource: 'c0_opposite' | 'c0_any' = isC0Opposite ? 'c0_opposite' : 'c0_any';
            if (canTryFirst && evaluateSecondCandleEngulf(c0!, c1, 'SHORT')) {
              firstCandleEngulfPassed = true;
              secondEngulfPassed = true;
              secondEngulfRef = buildSecondEngulfRef(c0!, c1, 'SHORT', firstRefSource);
              fired = true;
              rejected = false;
              description = isC0Opposite
                ? `MACD Impulse Red #1 engulfed opposite prev candle (${engulfModeLabel})`
                : `MACD Impulse Red #1 engulfed prev candle (any dir, ${engulfModeLabel})`;
            } else {
              secondEngulfRef = canTryFirst
                ? buildSecondEngulfRef(c0!, c1, 'SHORT', firstRefSource)
                : (c1 ? buildSecondEngulfRef(c1, null, 'SHORT', 'c1') : null);
              secondEngulfPassed = false;
              fired = false;
              rejected = false;
              description = canTryFirst
                ? (allowFirstCandleEngulfAny && !isC0Opposite
                    ? `MACD Impulse Red #1 armed — waiting for candle #2 or #1 engulf of prev candle (${engulfModeLabel})`
                    : `MACD Impulse Red #1 armed — waiting for candle #2 or #1 engulf of opposite prev candle (${engulfModeLabel})`)
                : `MACD Impulse Red #1 armed — waiting for candle #2 to engulf (${engulfModeLabel})`;
            }
          } else if (count === 2) {
            const c1 = candles[candles.length - 2];
            const c2 = candles[candles.length - 1];
            secondEngulfRef = c1 ? buildSecondEngulfRef(c1, c2 || null, 'SHORT', 'c1') : null;
            secondEngulfPassed = Boolean(c1 && c2 && evaluateSecondCandleEngulf(c1, c2, 'SHORT'));
            if (!secondEngulfPassed) {
              fired = false;
              rejected = false;
              description = `MACD Impulse Red #2 waiting to engulf candle #1 (${engulfModeLabel})`;
            } else {
              description = `MACD Impulse Red #2 engulfed candle #1 (${engulfModeLabel})`;
            }
          }
        }

        if (strictExpansion && !(secondCandleEngulf !== 'off' && count === 1 && !firstCandleEngulfPassed)) {
          if (count === 1) {
            const prevGreen = idx >= 0 ? histogram[idx] : 0;
            strictRefHist = prevGreen;
            strictExpansionPassed = Math.abs(currHist) > Math.abs(prevGreen);
            if (!strictExpansionPassed) {
              fired = false;
              rejected = true;
              description = `Rejected: Red #1 (${roundTo(currHist, 8)}) is not strictly expanding over previous Green (${roundTo(prevGreen, 8)})`;
            }
          } else {
            const prevRed = histogram[histogram.length - 2];
            strictRefHist = prevRed;
            strictExpansionPassed = Math.abs(currHist) > Math.abs(prevRed);
            if (!strictExpansionPassed) {
              fired = false;
              rejected = true;
              description = `Rejected: Red #2 (${roundTo(currHist, 8)}) is not expanding over Red #1 (${roundTo(prevRed, 8)})`;
            }
          }
        }
      } else {
        fired = false;
        rejected = count > maxEntryCandle;
        description = `Rejected: Red bar count is ${count} (Entry Window: 1-${maxEntryCandle})`;
      }
    }

    if (pullbackEval?.exceeded) {
      if (fired) {
        description = formatPullbackRejectionDescription(pullbackEval);
      }
      fired = false;
      rejected = true;
    } else if (pullbackEval?.searchingCross) {
      if (fired) {
        description = `Locating ${pullbackEval.anchorLabel} cross in extended history…`;
      }
      fired = false;
    }

    if (minimal) return fired;

    const isAlignedColor = side === 'SHORT' ? currHist < 0 : currHist > 0;
    const windowPassed = count >= 1 && count <= maxEntryCandle;
    const engulfConfirmed =
      (count === 2 && secondEngulfPassed) || (count === 1 && firstCandleEngulfPassed);
    const secondEngulfArmed = Boolean(
      secondCandleEngulf !== 'off' &&
      !rejected &&
      ((count === 1 && !firstCandleEngulfPassed) || (count === 2 && !secondEngulfPassed)),
    );

    return {
      fired,
      rejected,
      status: fired ? 'fired' : rejected ? 'blocked' : 'approaching',
      value: count,
      threshold: maxEntryCandle,
      insufficientData,
      unit: 'bars',
      metric: 'MACD Impulse',
      description,
      macd_filter: {
        enabled: true,
        mode: 'macd_impulse',
        fast: fastPeriod,
        slow: slowPeriod,
        signal: signalPeriod,
        histogram: roundTo(currHist, 8),
        prev_histogram: roundTo(prevHist, 8),
        recent_hist: recentHist,
        bar_count: count,
        max_entry_candle: maxEntryCandle,
        strict_expansion: strictExpansion,
        ...(secondCandleEngulf !== 'off'
          ? {
              second_candle_engulf: secondCandleEngulf,
              second_candle_engulf_passed: engulfConfirmed,
              second_candle_engulf_armed: secondEngulfArmed,
              first_candle_engulf_opposite: allowFirstCandleEngulfOpposite,
              first_candle_engulf_any: allowFirstCandleEngulfAny,
              first_candle_engulf_passed: count === 1 && firstCandleEngulfPassed,
              ...(secondEngulfRef ? { second_candle_engulf_ref: secondEngulfRef } : {}),
            }
          : {}),
        aligned: fired,
        rejected,
        expected_sign: side === 'SHORT' ? 'negative' : 'positive',
        expected_label: side === 'SHORT' ? 'Red (-Hist)' : 'Green (+Hist)',
        ...pullbackMeta,
        gates: [
          {
            key: 'hist_color',
            label: side === 'SHORT' ? 'Hist < 0 (Red)' : 'Hist > 0 (Green)',
            passed: isAlignedColor,
            value: `${currHist >= 0 ? '+' : ''}${roundTo(currHist, 6)}`,
          },
          {
            key: 'bar_window',
            label: `Window (1–${maxEntryCandle} bars)`,
            passed: windowPassed,
            rejected: count > maxEntryCandle,
            value: `Bar #${count} / ${maxEntryCandle}`,
          },
          ...(strictExpansion
            ? [
                {
                  key: 'strict_expansion',
                  label: 'Strict Expansion',
                  passed: windowPassed && strictExpansionPassed,
                  rejected:
                    windowPassed &&
                    !strictExpansionPassed &&
                    !(secondCandleEngulf !== 'off' && count === 1 && !firstCandleEngulfPassed),
                  value:
                    secondCandleEngulf !== 'off' && count === 1 && !firstCandleEngulfPassed
                      ? 'Checked on #2'
                      : `${roundTo(Math.abs(currHist), 5)} vs ${roundTo(Math.abs(strictRefHist), 5)}`,
                },
              ]
            : []),
          ...(secondCandleEngulf !== 'off'
            ? [
                {
                  key: 'second_candle_engulf',
                  label: allowFirstCandleEngulfAny
                    ? `Engulf #1 Any / #2 (${engulfModeLabel})`
                    : allowFirstCandleEngulfOpposite
                      ? `Engulf #1 Opp / #2 (${engulfModeLabel})`
                      : `2nd Engulf (${engulfModeLabel})`,
                  passed: engulfConfirmed,
                  rejected: count > maxEntryCandle,
                  armed: secondEngulfArmed,
                  value:
                    count === 1
                      ? firstCandleEngulfPassed
                        ? (secondEngulfRef?.ref_source === 'c0_any' ? '#1 Engulfed Any' : '#1 Engulfed Opp')
                        : 'Bar #1 armed'
                      : count === 2
                        ? secondEngulfPassed
                          ? 'Engulfed'
                          : 'Awaiting engulf'
                        : 'Window passed',
                },
              ]
            : []),
          ...(pullbackEval ? [pullbackEval.gate] : []),
        ],
      },
    };
  } catch (error) {
    ctx.logger.debug(`MACD Impulse signal error: ${error instanceof Error ? error.message : String(error)}`);
    return {
      fired: false,
      value: 0,
      threshold: 2,
      unit: 'bars',
      metric: 'MACD Impulse',
      description: 'Signal error',
    };
  }
}

export function macdPbcSignal(
  ctx: SignalEngineContext,
  symbol: string,
  config: any,
  interval: string,
  side?: 'LONG' | 'SHORT',
  purpose?: 'entry' | 'exit',
  passedCandles?: Candle[],
  minimal?: boolean,
  signalType: string = 'macd_pbc',
): boolean | SignalDetail {
  try {
    const params = config.signal_params || {};
    const fastPeriod = parseInt(String(ctx.resolveSignalParam(params, signalType, 'macd_pbc', 'macd_fast', config.macd_fast || '12')), 10) || 12;
    const slowPeriod = parseInt(String(ctx.resolveSignalParam(params, signalType, 'macd_pbc', 'macd_slow', config.macd_slow || '26')), 10) || 26;
    const signalPeriod = parseInt(String(ctx.resolveSignalParam(params, signalType, 'macd_pbc', 'macd_signal', config.macd_signal || '9')), 10) || 9;
    const trendEmaPeriod = parseInt(String(ctx.resolveSignalParam(params, signalType, 'macd_pbc', 'macd_pbc_trend_ema', config.macd_pbc_trend_ema || '50')), 10) || 50;
    const lookbackWindow = parseInt(String(ctx.resolveSignalParam(params, signalType, 'macd_pbc', 'macd_pbc_lookback', config.macd_pbc_lookback || '10')), 10) || 10;
    const maxContinuation = Math.max(1, parseInt(String(ctx.resolveSignalParam(params, signalType, 'macd_pbc', 'macd_pbc_max_continuation', config.macd_pbc_max_continuation || '2')), 10) || 2);

    const candles = passedCandles || ctx.klineStore.getRawCandles(symbol, interval);
    const absoluteMin = Math.max(Math.max(fastPeriod, slowPeriod) + signalPeriod, trendEmaPeriod + 1);
    const minRequired = Math.max((Math.max(fastPeriod, slowPeriod) + signalPeriod) * 2, trendEmaPeriod * 2);

    if (candles.length < absoluteMin) {
      return {
        fired: false,
        value: 0,
        threshold: 0,
        unit: '',
        metric: 'MACD PBC',
        description: 'Insufficient candle data',
        insufficientData: true,
      };
    }

    const currentCandle = candles[candles.length - 1];
    const emaRes = ctx.calcEMA(candles, trendEmaPeriod, interval, symbol, `EMA(${trendEmaPeriod})`);
    const trendEma = emaRes.value;

    const isBullishTrend = currentCandle.close > trendEma;
    const trendAligned = side === 'SHORT' ? !isBullishTrend : isBullishTrend;

    if ((side === 'LONG' && !isBullishTrend) || (side === 'SHORT' && isBullishTrend)) {
      if (minimal) return false;
      const { histogram: earlyHist } = ctx.calculateMACD(
        candles,
        fastPeriod,
        slowPeriod,
        signalPeriod,
        symbol,
        interval,
      );
      const eLen = earlyHist.length;
      const eCurrHist = eLen > 0 ? earlyHist[eLen - 1] : 0;
      const ePrevHist = eLen > 1 ? earlyHist[eLen - 2] : 0;
      const eSlopeExpanding = side === 'SHORT' ? eCurrHist < ePrevHist : eCurrHist > ePrevHist;
      const earlyPullbackEval = ctx.evaluateMacdPullbackLimitAfterEmaDual({
        symbol,
        config,
        interval,
        candles,
        histogram: earlyHist,
        fastPeriod,
        slowPeriod,
        signalPeriod,
        side,
        purpose,
        signalType,
        baseType: 'macd_pbc',
        defaultMode: 'slope_pullback',
        allowHistoryFetch: false,
      });
      return {
        fired: false,
        value: roundTo(currentCandle.close, 8),
        threshold: roundTo(trendEma, 8),
        unit: 'price',
        metric: 'MACD PBC',
        description:
          side === 'LONG'
            ? `Price (${currentCandle.close}) is below Trend EMA(${trendEmaPeriod}) (${trendEma.toFixed(4)})`
            : `Price (${currentCandle.close}) is above Trend EMA(${trendEmaPeriod}) (${trendEma.toFixed(4)})`,
        threshold_is_price: true,
        macd_filter: {
          enabled: true,
          mode: 'macd_pbc',
          fast: fastPeriod,
          slow: slowPeriod,
          signal: signalPeriod,
          histogram: roundTo(eCurrHist, 8),
          prev_histogram: roundTo(ePrevHist, 8),
          recent_hist: earlyHist.slice(-6).map((v) => roundTo(v, 8)),
          aligned: false,
          rejected: Boolean(earlyPullbackEval?.exceeded),
          expected_sign: side === 'SHORT' ? 'negative' : 'positive',
          expected_label: side === 'SHORT' ? 'Expanding -Slope' : 'Expanding +Slope',
          ...ctx.buildPullbackFilterMeta(earlyPullbackEval),
          gates: [
            {
              key: 'trend_ema',
              label: `Trend EMA(${trendEmaPeriod})`,
              passed: false,
              value: `${roundTo(currentCandle.close, 4)} vs ${roundTo(trendEma, 4)}`,
            },
            {
              key: 'pullback',
              label: `Pullback (${lookbackWindow}b)`,
              passed: false,
              value: 'Blocked by Trend',
            },
            {
              key: 'slope',
              label: side === 'SHORT' ? 'Slope (< Prev)' : 'Slope (> Prev)',
              passed: eSlopeExpanding,
              value: `${roundTo(ePrevHist, 5)} → ${roundTo(eCurrHist, 5)}`,
            },
            {
              key: 'cont_window',
              label: `Window (1–${maxContinuation}b)`,
              passed: false,
              value: `0 / ${maxContinuation}`,
            },
            ...(earlyPullbackEval ? [earlyPullbackEval.gate] : []),
          ],
        },
      };
    }

    const { histogram, insufficientData } = ctx.calculateMACD(
      candles,
      fastPeriod,
      slowPeriod,
      signalPeriod,
      symbol,
      interval,
    );

    const hLen = histogram.length;
    const currHist = histogram[hLen - 1];
    const prevHist = histogram[hLen - 2];

    let fired = false;
    let rejected = false;
    let continuationCount = 0;
    let description = '';
    let slPrice = 0;

    const startScanIdx = Math.max(0, candles.length - lookbackWindow);
    let extremeVal = side === 'LONG' ? Infinity : -Infinity;
    for (let i = startScanIdx; i < candles.length; i++) {
      if (side === 'LONG') {
        if (candles[i].low < extremeVal) extremeVal = candles[i].low;
      } else {
        if (candles[i].high > extremeVal) extremeVal = candles[i].high;
      }
    }
    slPrice = extremeVal;

    let hadPullback = false;
    const startScan = hLen - 2;
    const endScan = Math.max(1, hLen - 1 - lookbackWindow);
    for (let i = startScan; i >= endScan; i--) {
      const histPrev = histogram[i];
      const histPrevPrev = histogram[i - 1];
      if (side === 'LONG') {
        if (histPrev < histPrevPrev) {
          hadPullback = true;
          break;
        }
      } else {
        if (histPrev > histPrevPrev) {
          hadPullback = true;
          break;
        }
      }
    }

    const slopeExpanding = side === 'SHORT' ? currHist < prevHist : currHist > prevHist;

    if (side === 'LONG') {
      const isExpandingPositive = currHist > prevHist;

      if (isExpandingPositive && hadPullback) {
        let idx = hLen - 1;
        while (idx >= 1 && histogram[idx] > histogram[idx - 1]) {
          continuationCount++;
          idx--;
        }

        if (purpose !== 'exit' && continuationCount > maxContinuation) {
          fired = false;
          rejected = true;
          description = `Rejected: MACD PBC continuation candle count is ${continuationCount} (Entry Window: 1-${maxContinuation})`;
        } else {
          fired = true;
          description = `MACD Pullback-to-Continuation LONG confirmed. Slope reversed: ${roundTo(prevHist, 8)} -> ${roundTo(currHist, 8)}. Stop-Loss armed at Swing Low: ${roundTo(slPrice, 8)}`;
        }
      } else if (!isExpandingPositive) {
        description = `Histogram is not expanding positive: ${roundTo(prevHist, 8)} -> ${roundTo(currHist, 8)}`;
      } else {
        description = `No pullback detected in prior ${lookbackWindow} bars`;
      }
    } else if (side === 'SHORT') {
      const isExpandingNegative = currHist < prevHist;

      if (isExpandingNegative && hadPullback) {
        let idx = hLen - 1;
        while (idx >= 1 && histogram[idx] < histogram[idx - 1]) {
          continuationCount++;
          idx--;
        }

        if (purpose !== 'exit' && continuationCount > maxContinuation) {
          fired = false;
          rejected = true;
          description = `Rejected: MACD PBC continuation candle count is ${continuationCount} (Entry Window: 1-${maxContinuation})`;
        } else {
          fired = true;
          description = `MACD Pullback-to-Continuation SHORT confirmed. Slope reversed: ${roundTo(prevHist, 8)} -> ${roundTo(currHist, 8)}. Stop-Loss armed at Swing High: ${roundTo(slPrice, 8)}`;
        }
      } else if (!isExpandingNegative) {
        description = `Histogram is not expanding negative: ${roundTo(prevHist, 8)} -> ${roundTo(currHist, 8)}`;
      } else {
        description = `No pullback detected in prior ${lookbackWindow} bars`;
      }
    }

    const pullbackEval = ctx.evaluateMacdPullbackLimitAfterEmaDual({
      symbol,
      config,
      interval,
      candles,
      histogram,
      fastPeriod,
      slowPeriod,
      signalPeriod,
      side,
      purpose,
      signalType,
      baseType: 'macd_pbc',
      defaultMode: 'slope_pullback',
      allowHistoryFetch: trendAligned && hadPullback && slopeExpanding,
    });
    if (pullbackEval?.exceeded) {
      if (fired) {
        description = formatPullbackRejectionDescription(pullbackEval);
      }
      fired = false;
      rejected = true;
    } else if (pullbackEval?.searchingCross) {
      if (fired) {
        description = `Locating ${pullbackEval.anchorLabel} cross in extended history…`;
      }
      fired = false;
    }

    if (minimal) return fired;

    const triggerPatternHigh = roundTo(currentCandle.high, 8);
    const triggerPatternLow = roundTo(currentCandle.low, 8);
    const triggerBodyHigh = roundTo(Math.max(currentCandle.open, currentCandle.close), 8);
    const triggerBodyLow = roundTo(Math.min(currentCandle.open, currentCandle.close), 8);

    return {
      fired,
      rejected,
      status: fired ? 'fired' : rejected ? 'blocked' : 'approaching',
      value: roundTo(currHist, 8),
      threshold: roundTo(prevHist, 8),
      insufficientData: insufficientData || emaRes.insufficientData || (candles.length < minRequired),
      unit: 'histogram',
      metric: 'MACD PBC',
      description,
      slPrice: fired ? roundTo(slPrice, 8) : undefined,
      pattern_high: fired ? triggerPatternHigh : undefined,
      pattern_low: fired ? triggerPatternLow : undefined,
      body_high: fired ? triggerBodyHigh : undefined,
      body_low: fired ? triggerBodyLow : undefined,
      macd_filter: {
        enabled: true,
        mode: 'macd_pbc',
        fast: fastPeriod,
        slow: slowPeriod,
        signal: signalPeriod,
        histogram: roundTo(currHist, 8),
        prev_histogram: roundTo(prevHist, 8),
        recent_hist: histogram.slice(-6).map((v) => roundTo(v, 8)),
        aligned: fired,
        rejected,
        expected_sign: side === 'SHORT' ? 'negative' : 'positive',
        expected_label: side === 'SHORT' ? 'Expanding -Slope' : 'Expanding +Slope',
        ...ctx.buildPullbackFilterMeta(pullbackEval),
        gates: [
          {
            key: 'trend_ema',
            label: `Trend EMA(${trendEmaPeriod})`,
            passed: trendAligned,
            value: `${roundTo(currentCandle.close, 4)} ${side === 'SHORT' ? '<' : '>'} ${roundTo(trendEma, 4)}`,
          },
          {
            key: 'pullback',
            label: `Pullback (${lookbackWindow}b)`,
            passed: hadPullback,
            value: hadPullback ? 'Detected' : 'Waiting',
          },
          {
            key: 'slope',
            label: side === 'SHORT' ? 'Slope (< Prev)' : 'Slope (> Prev)',
            passed: slopeExpanding,
            value: `${roundTo(prevHist, 5)} → ${roundTo(currHist, 5)}`,
          },
          {
            key: 'cont_window',
            label: `Window (1–${maxContinuation}b)`,
            passed: continuationCount >= 1 && continuationCount <= maxContinuation,
            rejected: purpose !== 'exit' && continuationCount > maxContinuation,
            value: continuationCount > 0 ? `Bar #${continuationCount} / ${maxContinuation}` : `0 / ${maxContinuation}`,
          },
          ...(pullbackEval ? [pullbackEval.gate] : []),
        ],
      },
    };
  } catch (error) {
    ctx.logger.debug(`MACD PBC signal error: ${error instanceof Error ? error.message : String(error)}`);
    return {
      fired: false,
      value: 0,
      threshold: 0,
      unit: 'histogram',
      metric: 'MACD PBC',
      description: 'Signal error',
    };
  }
}

export function scoreMacdDivConvForSymbol(
  ctx: SignalEngineContext,
  symbol: string,
  interval: string,
  opts: {
    mode?: MacdDivConvMode;
    pivotWindow?: number;
    fastPeriod?: number;
    slowPeriod?: number;
    signalPeriod?: number;
    preferredSide?: 'LONG' | 'SHORT' | 'BOTH';
    candles?: Candle[];
  } = {},
): MacdPatternResult | null {
  const candles = opts.candles || ctx.klineStore.getRawCandles(symbol, interval);
  const fast = opts.fastPeriod || 12;
  const slow = opts.slowPeriod || 26;
  const sig = opts.signalPeriod || 9;
  const mode: MacdDivConvMode = opts.mode || 'all';
  const pivotW = Math.min(5, Math.max(2, Math.floor(opts.pivotWindow || 3)));
  const preferredSide = opts.preferredSide || 'BOTH';

  if (!candles || candles.length < Math.max(fast, slow) + sig + pivotW + 4) {
    return null;
  }

  const closedIdx = candles.length >= 2 ? candles.length - 2 : candles.length - 1;
  const lastClosedTime = candles[closedIdx]?.time || 0;
  const cacheKey = `${symbol}:${interval}:${fast}:${slow}:${sig}:${mode}:${pivotW}:${preferredSide}:${candles.length}:${lastClosedTime}`;
  const cached = ctx.caches.macdDivCache.get(cacheKey);
  if (cached !== undefined) {
    return cached.result;
  }

  const macdData = ctx.calculateMACD(candles, fast, slow, sig, symbol, interval);
  if (!macdData || macdData.macdLine.length !== candles.length) {
    return null;
  }

  const closedSlice = candles.length > 30 ? candles.slice(0, closedIdx + 1) : candles;
  const sliceLen = closedSlice.length;
  const macdLineSlice = macdData.macdLine.slice(0, sliceLen);
  const signalLineSlice = macdData.signalLine.slice(0, sliceLen);
  const histogramSlice = macdData.histogram.slice(0, sliceLen);
  const warmupEnd = Math.min(sliceLen, Math.max(fast, slow) - 1);
  for (let i = 0; i < warmupEnd; i++) {
    macdLineSlice[i] = NaN;
    signalLineSlice[i] = NaN;
    histogramSlice[i] = NaN;
  }
  const result = detectMacdDivConvPattern(
    closedSlice,
    {
      macdLine: macdLineSlice,
      signalLine: signalLineSlice,
      histogram: histogramSlice,
    },
    {
      mode,
      pivotWindow: pivotW,
      preferredSide,
    },
  );

  if (ctx.caches.macdDivCache.size >= SignalEngineCaches.MACD_DIV_CACHE_MAX) {
    const oldestKey = ctx.caches.macdDivCache.keys().next().value;
    if (oldestKey !== undefined) ctx.caches.macdDivCache.delete(oldestKey);
  }
  ctx.caches.macdDivCache.set(cacheKey, { result });
  return result;
}

export function macdDivergenceSignal(
  ctx: SignalEngineContext,
  symbol: string,
  config: any,
  interval: string,
  side?: 'LONG' | 'SHORT',
  purpose?: 'entry' | 'exit',
  passedCandles?: Candle[],
  minimal?: boolean,
  signalType: string = 'macd_divergence',
): boolean | SignalDetail {
  try {
    const baseKey = signalType.startsWith('macd_convergence') ? 'macd_convergence' : 'macd_divergence';
    const params = config.signal_params || {};
    const fastPeriod =
      parseInt(String(ctx.resolveSignalParam(params, signalType, baseKey, 'macd_fast', config.macd_fast || '12')), 10) || 12;
    const slowPeriod =
      parseInt(String(ctx.resolveSignalParam(params, signalType, baseKey, 'macd_slow', config.macd_slow || '26')), 10) || 26;
    const signalPeriod =
      parseInt(String(ctx.resolveSignalParam(params, signalType, baseKey, 'macd_signal', config.macd_signal || '9')), 10) || 9;
    const rawMode = String(
      ctx.resolveSignalParam(
        params,
        signalType,
        baseKey,
        'macd_div_mode',
        baseKey === 'macd_convergence' ? 'convergence' : (config.macd_div_mode || 'all'),
      ),
    )
      .trim()
      .toLowerCase();
    const mode: MacdDivConvMode = (['all', 'both', 'regular', 'hidden', 'convergence'].includes(rawMode)
      ? rawMode
      : 'all') as MacdDivConvMode;
    const minScore = Math.min(
      100,
      Math.max(
        0,
        parseInt(
          String(ctx.resolveSignalParam(params, signalType, baseKey, 'macd_div_min_score', config.macd_div_min_score ?? '65')),
          10,
        ) || 65,
      ),
    );
    const pivotWindow = Math.min(
      5,
      Math.max(
        2,
        parseInt(
          String(ctx.resolveSignalParam(params, signalType, baseKey, 'macd_div_pivot_window', config.macd_div_pivot_window ?? '3')),
          10,
        ) || 3,
      ),
    );

    const candles = passedCandles || ctx.klineStore.getRawCandles(symbol, interval);
    const minRequired = Math.max(Math.max(fastPeriod, slowPeriod) + signalPeriod + pivotWindow + 4, 34);

    if (candles.length < minRequired) {
      if (minimal) return false;
      return {
        fired: false,
        value: 0,
        threshold: minScore,
        unit: 'pts',
        metric: 'MACD Div/Conv Score',
        description: `Insufficient candles (${candles.length}/${minRequired})`,
        insufficientData: true,
      };
    }

    const preferredSide: 'LONG' | 'SHORT' | 'BOTH' =
      side === 'LONG' || side === 'SHORT' ? side : 'BOTH';

    const pattern = ctx.scoreMacdDivConvForSymbol(symbol, interval, {
      mode,
      pivotWindow,
      fastPeriod,
      slowPeriod,
      signalPeriod,
      preferredSide,
      candles,
    });

    const score = pattern ? pattern.score : 0;
    const sideMatches = !side || (pattern ? pattern.direction === side : false);
    let fired = Boolean(pattern && sideMatches && score >= minScore);
    let rejected = false;
    let pullbackEval: MacdPullbackEvaluation | null = null;
    let macdFilterMeta: any = undefined;

    const { maxPullbacks } = ctx.resolvePullbackLimitConfig(params, config, signalType, baseKey, 'zero_trough');
    if (purpose !== 'exit' && maxPullbacks > 0 && (side === 'LONG' || side === 'SHORT')) {
      const macdRes = ctx.calculateMACD(candles, fastPeriod, slowPeriod, signalPeriod, symbol, interval);
      if (!macdRes.insufficientData && macdRes.histogram.length > 0) {
        pullbackEval = ctx.evaluateMacdPullbackLimitAfterEmaDual({
          symbol,
          config,
          interval,
          candles,
          histogram: macdRes.histogram,
          fastPeriod,
          slowPeriod,
          signalPeriod,
          side,
          purpose,
          signalType,
          baseType: baseKey,
          defaultMode: 'zero_trough',
          allowHistoryFetch: Boolean(pattern && sideMatches && score >= minScore),
        });
        if (pullbackEval?.exceeded) {
          fired = false;
          rejected = true;
        } else if (pullbackEval?.searchingCross) {
          fired = false;
        }
        if (!minimal && pullbackEval) {
          const hLen = macdRes.histogram.length;
          const currHist = macdRes.histogram[hLen - 1] ?? 0;
          const prevHist = hLen >= 2 ? macdRes.histogram[hLen - 2] : 0;
          macdFilterMeta = {
            enabled: true,
            mode: baseKey,
            fast: fastPeriod,
            slow: slowPeriod,
            signal: signalPeriod,
            histogram: roundTo(currHist, 8),
            prev_histogram: roundTo(prevHist, 8),
            recent_hist: macdRes.histogram.slice(-6).map((v) => roundTo(v, 8)),
            aligned: fired,
            rejected,
            expected_sign: side === 'SHORT' ? 'negative' : 'positive',
            expected_label: side === 'SHORT' ? 'Bearish Div/Conv' : 'Bullish Div/Conv',
            ...ctx.buildPullbackFilterMeta(pullbackEval),
            gates: [pullbackEval.gate],
          };
        }
      }
    }

    if (minimal) return fired;

    return {
      fired,
      rejected,
      status: fired ? 'fired' : rejected ? 'blocked' : (pullbackEval?.searchingCross || score >= minScore * 0.75) ? 'approaching' : undefined,
      value: score,
      threshold: minScore,
      unit: 'pts',
      metric: 'MACD Div/Conv Score',
      description: rejected && pullbackEval
        ? formatPullbackRejectionDescription(pullbackEval)
        : pullbackEval?.searchingCross
          ? `Locating ${pullbackEval.anchorLabel} cross in extended history…`
          : pattern
            ? pattern.description
            : `No MACD ${mode === 'all' ? 'Div/Conv' : mode} pattern ≥ ${minScore} pts`,
      macd_pattern: pattern,
      ...(macdFilterMeta ? { macd_filter: macdFilterMeta } : {}),
    };
  } catch (error) {
    ctx.logger.debug(`MACD Div/Conv signal error: ${error instanceof Error ? error.message : String(error)}`);
    return {
      fired: false,
      value: 0,
      threshold: 65,
      unit: 'pts',
      metric: 'MACD Div/Conv Score',
      description: 'Signal error',
    };
  }
}

export function macdFadeSignal(
  ctx: SignalEngineContext,
  symbol: string,
  config: any,
  interval: string,
  side?: 'LONG' | 'SHORT',
  _purpose?: 'entry' | 'exit',
  passedCandles?: Candle[],
  minimal?: boolean,
): boolean | SignalDetail {
  try {
    const params = config.signal_params || {};
    const fastPeriod = parseInt(params.macd_fast || '12', 10);
    const slowPeriod = parseInt(params.macd_slow || '26', 10);
    const signalPeriod = parseInt(params.macd_signal || '9', 10);

    const maxPeriod = Math.max(fastPeriod, slowPeriod) + signalPeriod;
    const candles = passedCandles || ctx.klineStore.getRawCandles(symbol, interval);

    if (candles.length < maxPeriod + 5) {
      return {
        fired: false,
        value: 0,
        threshold: 0,
        unit: '',
        metric: 'MACD Fade',
        description: 'Insufficient candle data',
        insufficientData: true,
      };
    }

    const { histogram, insufficientData } = ctx.calculateMACD(
      candles,
      fastPeriod,
      slowPeriod,
      signalPeriod,
      symbol,
      interval,
    );

    if (histogram.length < 5) {
      return {
        fired: false,
        value: 0,
        threshold: 0,
        unit: '',
        metric: 'MACD Fade',
        description: 'No histogram generated',
        insufficientData: true,
      };
    }

    const currHist = histogram[histogram.length - 1];
    const prevHist = histogram[histogram.length - 2];
    const prevPrevHist = histogram[histogram.length - 3];

    let fired = false;
    let description = '';

    if (side === 'LONG') {
      if (currHist < 0) {
        fired = true;
        description = `MACD flipped bearish (Red histogram: ${roundTo(currHist, 8)})`;
      } else if (currHist < prevHist && prevHist < prevPrevHist) {
        fired = true;
        description = `MACD contracting for 2 bars: ${roundTo(prevPrevHist, 8)} -> ${roundTo(prevHist, 8)} -> ${roundTo(currHist, 8)}`;
      } else {
        fired = false;
        description = 'MACD momentum holding or expanding';
      }
    } else if (side === 'SHORT') {
      if (currHist > 0) {
        fired = true;
        description = `MACD flipped bullish (Green histogram: ${roundTo(currHist, 8)})`;
      } else if (currHist > prevHist && prevHist > prevPrevHist) {
        fired = true;
        description = `MACD contracting for 2 bars: ${roundTo(prevPrevHist, 8)} -> ${roundTo(prevHist, 8)} -> ${roundTo(currHist, 8)}`;
      } else {
        fired = false;
        description = 'MACD momentum holding or expanding';
      }
    }

    if (minimal) return fired;

    const flippedZero = side === 'SHORT' ? currHist > 0 : currHist < 0;
    const contracted2Bars =
      side === 'SHORT'
        ? currHist > prevHist && prevHist > prevPrevHist
        : currHist < prevHist && prevHist < prevPrevHist;

    return {
      fired,
      value: roundTo(currHist, 8),
      threshold: roundTo(prevHist, 8),
      insufficientData,
      unit: '',
      metric: 'MACD Fade',
      description,
      macd_filter: {
        enabled: true,
        mode: 'macd_fade',
        fast: fastPeriod,
        slow: slowPeriod,
        signal: signalPeriod,
        histogram: roundTo(currHist, 8),
        prev_histogram: roundTo(prevHist, 8),
        recent_hist: histogram.slice(-6).map((v) => roundTo(v, 8)),
        aligned: fired,
        rejected: false,
        expected_sign: side === 'SHORT' ? 'positive' : 'negative',
        expected_label: 'Contraction / Flip',
        gates: [
          {
            key: 'color_flip',
            label: side === 'SHORT' ? 'Flipped Green (> 0)' : 'Flipped Red (< 0)',
            passed: flippedZero,
            value: `${currHist >= 0 ? '+' : ''}${roundTo(currHist, 6)}`,
          },
          {
            key: 'contraction_2b',
            label: '2-Bar Contraction',
            passed: contracted2Bars,
            value: `${roundTo(prevPrevHist, 4)}→${roundTo(prevHist, 4)}→${roundTo(currHist, 4)}`,
          },
        ],
      },
    };
  } catch (error) {
    ctx.logger.debug(`MACD Fade signal error: ${error instanceof Error ? error.message : String(error)}`);
    return {
      fired: false,
      value: 0,
      threshold: 0,
      unit: '',
      metric: 'MACD Fade',
      description: 'Signal error',
    };
  }
}
