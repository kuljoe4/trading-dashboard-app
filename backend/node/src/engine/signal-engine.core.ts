import { Candle } from './kline_store.service';
import { SessionConfig } from '../models/SessionConfig';
import { roundTo } from '../lib/math';
import { MacdPullbackEvaluation } from './macd_pullback_limit';
import { SignalDetail, SignalEngineContext } from './signal-engine.types';

export function momentumPctSignal(
  ctx: SignalEngineContext,
  symbol: string,
  config: SessionConfig,
  interval: string,
  _side?: 'LONG' | 'SHORT',
  _purpose?: 'entry' | 'exit',
  passedCandles?: Candle[],
  minimal?: boolean,
  _signalType: string = 'engulfing',
): boolean | SignalDetail {
  const lookback = Math.max(config.scan_lookback || 3, 1);
  const candles = passedCandles || ctx.klineStore.getRawCandles(symbol, interval);
  const threshold = config.scan_pct_threshold || 0;

  if (candles.length < lookback + 1) {
    return {
      fired: false,
      value: 0,
      threshold,
      unit: '%',
      metric: 'Momentum',
      description: 'Insufficient candle data',
      insufficientData: true,
    };
  }

  const first = candles[candles.length - 1 - lookback].close;
  const last = candles[candles.length - 1].close;
  const pct = ((last - first) / first) * 100;
  const fired = Math.abs(pct) >= threshold;

  if (minimal) return fired;

  return {
    fired,
    value: roundTo(pct, 2),
    threshold,
    unit: '%',
    metric: 'Momentum',
    description: `Price moved ${pct.toFixed(2)}% over ${lookback} periods`,
  };
}

export function breakoutHlSignal(
  ctx: SignalEngineContext,
  symbol: string,
  config: SessionConfig,
  interval: string,
  side?: 'LONG' | 'SHORT',
  _purpose?: 'entry' | 'exit',
  passedCandles?: Candle[],
  minimal?: boolean,
): boolean | SignalDetail {
  const lookback = Math.max(config.scan_lookback || 3, 2);
  const candles = passedCandles || ctx.klineStore.getRawCandles(symbol, interval);

  if (candles.length < lookback + 1) {
    return {
      fired: false,
      value: 0,
      threshold: 0,
      unit: 'price',
      metric: 'Breakout',
      description: 'Insufficient candle data',
      insufficientData: true,
    };
  }

  const current = candles[candles.length - 1];
  const { minLow, maxHigh } = ctx.klineStore.getLookbackExtremes(symbol, interval, lookback, false);

  const isLong = side === 'LONG';
  const target = isLong ? minLow : maxHigh;
  const fired = isLong ? current.close <= target : current.close >= target;

  if (minimal) return fired;

  return {
    fired,
    value: roundTo(current.close, 8),
    threshold: roundTo(target, 8),
    unit: 'price',
    metric: 'Breakout HL',
    description: fired
      ? `Price breached ${isLong ? 'LOW' : 'HIGH'} of ${lookback} periods`
      : `Monitoring ${lookback} period ${isLong ? 'Low' : 'High'} level`,
    threshold_is_price: true,
    slPrice: roundTo(target, 8),
  };
}

export function engulfingSignal(
  ctx: SignalEngineContext,
  symbol: string,
  config: any,
  interval: string,
  side?: 'LONG' | 'SHORT',
  purpose?: 'entry' | 'exit',
  passedCandles?: Candle[],
  minimal?: boolean,
  signalType: string = 'engulfing',
): boolean | SignalDetail {
  try {
    const evaluatedSide = (purpose === 'exit' && side)
      ? (side === 'LONG' ? 'SHORT' : 'LONG')
      : side;
    side = evaluatedSide;

    const candles = passedCandles || ctx.klineStore.getRawCandles(symbol, interval);
    const params = config.signal_params || {};
    const lookbackVal = ctx.resolveSignalParam(params, signalType, 'engulfing', 'engulfing_lookback', config.engulfing_lookback || 1);
    const streakVal = ctx.resolveSignalParam(params, signalType, 'engulfing', 'engulfing_streak', config.engulfing_streak || 1);
    const sequentialVal = ctx.resolveSignalParam(params, signalType, 'engulfing', 'engulfing_sequential', config.engulfing_sequential !== false);
    const requireOppositeVal = ctx.resolveSignalParam(params, signalType, 'engulfing', 'engulfing_require_opposite', config.engulfing_require_opposite !== false);
    const modeVal = ctx.resolveSignalParam(params, signalType, 'engulfing', 'engulfing_mode', config.engulfing_mode || 'range');
    const volConfirmVal = ctx.resolveSignalParam(params, signalType, 'engulfing', 'engulfing_volume_confirm', config.engulfing_volume_confirm || false);
    const maxExpansionVal = ctx.resolveSignalParam(params, signalType, 'engulfing', 'engulfing_max_expansion_pct', config.engulfing_max_expansion_pct ?? config.engulfing_expansion_cap_pct ?? 0);

    const lookback = Math.max(parseInt(String(lookbackVal), 10) || 1, 1);
    const streakReq = Math.min(Math.max(parseInt(String(streakVal), 10) || lookback, 1), lookback);
    const sequential = sequentialVal === true || sequentialVal === 'true';
    const requireOpposite = !(requireOppositeVal === false || requireOppositeVal === 'false');
    const mode = String(modeVal);
    const volConfirm = volConfirmVal === true || volConfirmVal === 'true';
    const maxExpansion = Math.max(0, parseFloat(String(maxExpansionVal)) || 0);

    const closeOnlyMode = mode === 'close_range' || mode === 'close_body';
    const softMode = mode === 'soft_range' || mode === 'soft_body';

    if (candles.length < lookback + (closeOnlyMode ? 2 : 1)) {
      return {
        fired: false,
        value: candles[candles.length - 1]?.close || 0,
        threshold: 0,
        unit: 'price',
        metric: 'Engulfing',
        description: closeOnlyMode ? 'Waiting for closed confirmation candle' : 'Insufficient data',
        insufficientData: true,
      };
    }

    const signalIdx = closeOnlyMode ? candles.length - 2 : candles.length - 1;
    const curr = candles[signalIdx];
    const searchStartIdx = Math.max(0, signalIdx - lookback);

    let foundStreakStart = -1;
    let foundStreakEnd = -1;

    if (!requireOpposite) {
      const sStart = signalIdx - streakReq;
      if (sStart >= searchStartIdx) {
        foundStreakStart = sStart;
        foundStreakEnd = signalIdx;
      }
    } else if (sequential) {
      const sStart = signalIdx - streakReq;
      if (sStart >= searchStartIdx) {
        let allReverse = true;
        for (let i = sStart; i < signalIdx; i++) {
          const p = candles[i];
          const isReverse = side === 'LONG' ? p.close < p.open : p.close > p.open;
          if (!isReverse) { allReverse = false; break; }
        }
        if (allReverse) {
          foundStreakStart = sStart;
          foundStreakEnd = signalIdx;
        }
      }
    } else {
      for (let end = signalIdx; end >= searchStartIdx + streakReq; end--) {
        let allReverse = true;
        for (let i = end - streakReq; i < end; i++) {
          const p = candles[i];
          const isReverse = side === 'LONG' ? p.close < p.open : p.close > p.open;
          if (!isReverse) { allReverse = false; break; }
        }
        if (allReverse) {
          foundStreakStart = end - streakReq;
          foundStreakEnd = end;
          break;
        }
      }
    }

    if (foundStreakStart === -1) {
      return {
        fired: false,
        value: curr.close,
        threshold: 0,
        unit: 'price',
        metric: 'Engulfing',
        description: sequential
          ? `Previous ${streakReq} candles not ${side === 'LONG' ? 'bearish' : 'bullish'}`
          : `No ${streakReq}-candle ${side === 'LONG' ? 'bearish' : 'bullish'} streak found in last ${lookback} candles`,
        max_expansion_pct: maxExpansion > 0 ? maxExpansion : undefined,
        engulfing_pattern: {
          direction: side === 'SHORT' ? 'bearish' : 'bullish',
          mode,
          lookback,
          streak_required: streakReq,
          streak_found: 0,
          sequential,
          require_opposite: requireOpposite,
          volume_confirm: volConfirm,
          close_only: closeOnlyMode,
          soft_mode: softMode,
          expansion_pct: 0,
          max_expansion_pct: maxExpansion > 0 ? maxExpansion : null,
          over_cap: false,
          state: 'waiting_streak',
        },
      };
    }

    let aggregateHigh = -Infinity;
    let aggregateLow = Infinity;
    let aggregateBodyHigh = -Infinity;
    let aggregateBodyLow = Infinity;

    for (let i = foundStreakStart; i < foundStreakEnd; i++) {
      const p = candles[i];
      if (p.high > aggregateHigh) aggregateHigh = p.high;
      if (p.low < aggregateLow) aggregateLow = p.low;

      const bH = Math.max(p.open, p.close);
      const bL = Math.min(p.open, p.close);
      if (bH > aggregateBodyHigh) aggregateBodyHigh = bH;
      if (bL < aggregateBodyLow) aggregateBodyLow = bL;
    }

    const evaluateEngulfingAt = (idx: number, isVolConfirmReq: boolean): { fired: boolean; reason: string } => {
      const candle = candles[idx];
      const isBullish = candle.close > candle.open;
      const isBearish = candle.close < candle.open;

      const cBodyHigh = Math.max(candle.open, candle.close);
      const cBodyLow = Math.min(candle.open, candle.close);

      const bodyEngulfs = cBodyHigh > aggregateBodyHigh && cBodyLow < aggregateBodyLow;
      const rangeEngulfs = candle.high > aggregateHigh && candle.low < aggregateLow;

      const softRangeEngulfs = side === 'SHORT' ? candle.close < aggregateLow : candle.close > aggregateHigh;
      const softBodyEngulfs = side === 'SHORT' ? candle.close < aggregateBodyLow : candle.close > aggregateBodyHigh;

      const volumeConfirms = candle.volume > candles[idx - 1].volume;

      let evalFired = false;
      let evalReason = '';

      if (side === 'LONG') {
        if (!isBullish) {
          evalFired = false;
          evalReason = 'Not a bullish candle';
        } else {
          if (mode === 'body') evalFired = bodyEngulfs;
          else if (mode === 'range') evalFired = rangeEngulfs;
          else if (mode === 'strict') evalFired = bodyEngulfs && rangeEngulfs;
          else if (mode === 'close_range') evalFired = softRangeEngulfs;
          else if (mode === 'close_body') evalFired = softBodyEngulfs;
          else if (mode === 'soft_range') evalFired = softRangeEngulfs;
          else if (mode === 'soft_body') evalFired = softBodyEngulfs;

          if (evalFired && isVolConfirmReq && !volumeConfirms) {
            evalFired = false;
            evalReason = 'Insufficient volume confirmation';
          } else if (!evalFired) {
            evalReason = mode === 'body' ? 'Body did not engulf' :
              mode === 'range' ? 'Range did not engulf' :
              mode === 'strict' ? 'Strict engulfing failed' :
              mode === 'close_body' || mode === 'soft_body' ? `Close did not clear prior ${streakReq}-candle body high` :
              `Close did not clear prior ${streakReq}-candle high`;
          }
        }
      } else if (side === 'SHORT') {
        if (!isBearish) {
          evalFired = false;
          evalReason = 'Not a bearish candle';
        } else {
          if (mode === 'body') evalFired = bodyEngulfs;
          else if (mode === 'range') evalFired = rangeEngulfs;
          else if (mode === 'strict') evalFired = bodyEngulfs && rangeEngulfs;
          else if (mode === 'close_range') evalFired = softRangeEngulfs;
          else if (mode === 'close_body') evalFired = softBodyEngulfs;
          else if (mode === 'soft_range') evalFired = softRangeEngulfs;
          else if (mode === 'soft_body') evalFired = softBodyEngulfs;

          if (evalFired && isVolConfirmReq && !volumeConfirms) {
            evalFired = false;
            evalReason = 'Insufficient volume confirmation';
          } else if (!evalFired) {
            evalReason = mode === 'body' ? 'Body did not engulf' :
              mode === 'range' ? 'Range did not engulf' :
              mode === 'strict' ? 'Strict engulfing failed' :
              mode === 'close_body' || mode === 'soft_body' ? `Close did not clear prior ${streakReq}-candle body low` :
              `Close did not clear prior ${streakReq}-candle low`;
          }
        }
      } else {
        if (mode === 'body') evalFired = bodyEngulfs;
        else if (mode === 'range') evalFired = rangeEngulfs;
        else if (mode === 'close_range' || mode === 'soft_range') evalFired = candle.close > aggregateHigh || candle.close < aggregateLow;
        else if (mode === 'close_body' || mode === 'soft_body') evalFired = candle.close > aggregateBodyHigh || candle.close < aggregateBodyLow;
        else evalFired = bodyEngulfs && rangeEngulfs;

        if (evalFired && isVolConfirmReq && !volumeConfirms) evalFired = false;
      }

      if (evalFired && maxExpansion > 0) {
        let expansionPct = 0;
        if (side === 'LONG') {
          expansionPct = aggregateHigh > 0 ? ((candle.close - aggregateHigh) / aggregateHigh) * 100 : 0;
        } else if (side === 'SHORT') {
          expansionPct = aggregateLow > 0 ? ((aggregateLow - candle.close) / aggregateLow) * 100 : 0;
        } else {
          const longExp = aggregateHigh > 0 ? ((candle.close - aggregateHigh) / aggregateHigh) * 100 : 0;
          const shortExp = aggregateLow > 0 ? ((aggregateLow - candle.close) / aggregateLow) * 100 : 0;
          expansionPct = Math.max(longExp, shortExp);
        }

        if (expansionPct > maxExpansion) {
          evalFired = false;
          evalReason = `Entry overextended: expansion (${expansionPct.toFixed(2)}%) exceeds cap (${maxExpansion}%)`;
        }
      }

      return { fired: evalFired, reason: evalReason };
    };

    let alreadyEngulfed = false;
    for (let j = foundStreakEnd; j < signalIdx; j++) {
      const earlierEval = evaluateEngulfingAt(j, volConfirm);
      if (earlierEval.fired) {
        alreadyEngulfed = true;
        break;
      }
    }

    const currEval = evaluateEngulfingAt(signalIdx, volConfirm);
    let fired = currEval.fired;
    let reason = currEval.reason;

    if (fired && alreadyEngulfed) {
      fired = false;
      reason = 'Already engulfed by an earlier candle';
    }

    const threshold = (mode === 'close_body' || mode === 'soft_body')
      ? (side === 'SHORT' ? aggregateBodyLow : aggregateBodyHigh)
      : (side === 'SHORT' ? aggregateLow : aggregateHigh);

    const predictedSl = side === 'LONG' ? aggregateLow : aggregateHigh;

    const currExpansionPct = side === 'SHORT'
      ? (aggregateLow > 0 ? ((aggregateLow - curr.close) / aggregateLow) * 100 : 0)
      : (aggregateHigh > 0 ? ((curr.close - aggregateHigh) / aggregateHigh) * 100 : 0);

    if (minimal) return fired;

    const liveClose = candles[candles.length - 1]?.close ?? curr.close;
    const safeExpansionPct = currExpansionPct > 0 ? parseFloat(currExpansionPct.toFixed(2)) : 0;
    const overExpansionCap = maxExpansion > 0 && currExpansionPct > maxExpansion;
    const volumePassed = signalIdx > 0 ? curr.volume > candles[signalIdx - 1].volume : null;
    const expansionCapPrice = maxExpansion > 0
      ? (side === 'SHORT'
          ? (aggregateLow !== Infinity ? roundTo(aggregateLow * (1 - maxExpansion / 100), 8) : undefined)
          : (aggregateHigh !== -Infinity ? roundTo(aggregateHigh * (1 + maxExpansion / 100), 8) : undefined))
      : undefined;

    return {
      fired,
      rejected: overExpansionCap,
      status: fired ? 'fired' : overExpansionCap ? 'blocked' : alreadyEngulfed ? 'stale' : 'approaching',
      value: curr.close,
      closed_value: roundTo(curr.close, 8),
      live_price: roundTo(liveClose, 8),
      threshold,
      unit: 'price',
      metric: (closeOnlyMode || softMode) ? 'Close Engulf' : 'Engulfing',
      description: fired
        ? (softMode ? `Live candle broke through ${streakReq}-candle cluster` : closeOnlyMode ? `Closed candle close-engulfed ${streakReq}-candle streak` : requireOpposite ? `Engulfing pattern (${mode}) detected` : `Normal engulfing (${mode}, any prior dir) detected`)
        : (reason || 'No engulfing pattern'),
      threshold_is_price: true,
      pattern_low: aggregateLow !== Infinity ? aggregateLow : undefined,
      pattern_high: aggregateHigh !== -Infinity ? aggregateHigh : undefined,
      body_low: aggregateBodyLow !== Infinity ? aggregateBodyLow : undefined,
      body_high: aggregateBodyHigh !== -Infinity ? aggregateBodyHigh : undefined,
      streak_start: foundStreakStart,
      streak_end: foundStreakEnd,
      streak_start_ts: candles[foundStreakStart]?.time,
      streak_end_ts: candles[foundStreakEnd - 1]?.time,
      slPrice: predictedSl !== Infinity && predictedSl !== -Infinity ? predictedSl : undefined,
      mode,
      expansion_pct: safeExpansionPct,
      max_expansion_pct: maxExpansion > 0 ? maxExpansion : undefined,
      expansion_cap: expansionCapPrice,
      engulfing_pattern: {
        direction: side === 'SHORT' ? 'bearish' : 'bullish',
        mode,
        lookback,
        streak_required: streakReq,
        streak_found: Math.max(0, foundStreakEnd - foundStreakStart),
        sequential,
        require_opposite: requireOpposite,
        volume_confirm: volConfirm,
        volume_passed: volumePassed,
        close_only: closeOnlyMode,
        soft_mode: softMode,
        already_engulfed: alreadyEngulfed,
        expansion_pct: safeExpansionPct,
        max_expansion_pct: maxExpansion > 0 ? maxExpansion : null,
        expansion_cap: expansionCapPrice ?? null,
        over_cap: overExpansionCap,
        state: fired ? 'confirmed' : overExpansionCap ? 'over_cap' : alreadyEngulfed ? 'late' : 'waiting_break',
      },
    };
  } catch (error) {
    ctx.logger.debug(`Engulfing signal error: ${error instanceof Error ? error.message : String(error)}`);
    return { fired: false, value: passedCandles?.[passedCandles.length - 1]?.close || 0, threshold: 0, unit: 'error', metric: 'Engulfing', description: 'Signal error' };
  }
}

export function maSignal(
  ctx: SignalEngineContext,
  symbol: string,
  config: any,
  interval: string,
  _side?: 'LONG' | 'SHORT',
  _purpose?: 'entry' | 'exit',
  passedCandles?: Candle[],
  minimal?: boolean,
): boolean | SignalDetail {
  try {
    const period = parseInt(config.signal_params?.ma_period || '20', 10);
    const candles = passedCandles || ctx.klineStore.getRawCandles(symbol, interval);
    if (candles.length < period + 1) {
      return { fired: false, value: candles[candles.length - 1]?.close || 0, threshold: 0, unit: 'price', metric: 'MA Cross', description: 'Insufficient data', insufficientData: true, threshold_is_price: true };
    }

    const ma = ctx.calculateSMA(candles, candles.length - period - 1, candles.length - 1, symbol, interval, period);
    const prevClose = candles[candles.length - 2].close;
    const currClose = candles[candles.length - 1].close;
    const diff = currClose - ma;
    const prevDiff = prevClose - ma;
    const fired = (prevDiff <= 0 && diff > 0) || (prevDiff >= 0 && diff < 0);

    if (minimal) return fired;

    return {
      fired,
      value: roundTo(currClose, 8),
      threshold: roundTo(ma, 8),
      unit: 'price',
      metric: 'MA Cross',
      description: `Price crossed MA(${period})`,
      threshold_is_price: true,
      slPrice: roundTo(ma, 8),
    };
  } catch (error) {
    ctx.logger.debug(`MA signal error: ${error instanceof Error ? error.message : String(error)}`);
    return { fired: false, value: passedCandles?.[passedCandles.length - 1]?.close || 0, threshold: 0, unit: 'error', metric: 'MA Cross', description: 'Signal error', threshold_is_price: true };
  }
}

export function emaSignal(
  ctx: SignalEngineContext,
  symbol: string,
  config: any,
  interval: string,
  side?: 'LONG' | 'SHORT',
  purpose: 'entry' | 'exit' = 'entry',
  passedCandles?: Candle[],
  minimal?: boolean,
): boolean | SignalDetail {
  try {
    const params = config.signal_params || {};
    const period = purpose === 'exit'
      ? parseInt(params.exit_ema_period || params.ema_period || '12', 10)
      : parseInt(params.entry_ema_period || params.ema_period || '12', 10);

    const candles = passedCandles || ctx.klineStore.getRawCandles(symbol, interval);
    if (candles.length < period + 1) {
      return { fired: false, value: candles[candles.length - 1]?.close || 0, threshold: 0, unit: 'price', metric: 'EMA Cross', description: 'Insufficient data', insufficientData: true, threshold_is_price: true };
    }

    const emaTwo = ctx.calculateEMALastTwo(candles, period, interval, symbol);
    const emaRes = emaTwo
      ? { value: emaTwo.values[1], prevValue: emaTwo.values[0], insufficientData: emaTwo.insufficientData }
      : (() => {
          const fallback = ctx.calcEMA(candles, period, interval, symbol, `EMA(${period})`);
          return { value: fallback.value, prevValue: fallback.value, insufficientData: fallback.insufficientData };
        })();
    const ema = emaRes.value;
    const prevEma = emaRes.prevValue;
    const prevClose = candles[candles.length - 2].close;
    const currClose = candles[candles.length - 1].close;

    let fired = false;
    let isOnSatisfiedSide = false;

    if (purpose === 'entry') {
      if (side === 'LONG') {
        fired = prevClose <= prevEma && currClose > ema;
        isOnSatisfiedSide = currClose > ema;
      } else if (side === 'SHORT') {
        fired = prevClose >= prevEma && currClose < ema;
        isOnSatisfiedSide = currClose < ema;
      } else {
        fired = (prevClose <= prevEma && currClose > ema) || (prevClose >= prevEma && currClose < ema);
        isOnSatisfiedSide = true;
      }
    } else {
      if (side === 'LONG') {
        fired = prevClose >= prevEma && currClose < ema;
        isOnSatisfiedSide = currClose < ema;
      } else if (side === 'SHORT') {
        fired = prevClose <= prevEma && currClose > ema;
        isOnSatisfiedSide = currClose > ema;
      } else {
        fired = false;
        isOnSatisfiedSide = false;
      }
    }

    if (minimal) return fired;

    return {
      fired,
      status: fired ? 'fired' : isOnSatisfiedSide ? 'stale' : 'approaching',
      value: roundTo(currClose, 8),
      threshold: roundTo(ema, 8),
      insufficientData: emaRes.insufficientData,
      unit: 'price',
      metric: purpose === 'exit' ? 'Exit EMA Cross' : 'Entry EMA Cross',
      description: `Price crossed EMA(${period})`,
      threshold_is_price: true,
      slPrice: roundTo(ema, 8),
    };
  } catch (error) {
    ctx.logger.debug(`EMA signal error: ${error instanceof Error ? error.message : String(error)}`);
    return { fired: false, value: passedCandles?.[passedCandles.length - 1]?.close || 0, threshold: 0, unit: 'error', metric: 'EMA Cross', description: 'Signal error', threshold_is_price: true };
  }
}

export function emaDualSignal(
  ctx: SignalEngineContext,
  symbol: string,
  config: any,
  interval: string,
  side?: 'LONG' | 'SHORT',
  purpose: 'entry' | 'exit' = 'entry',
  passedCandles?: Candle[],
  minimal?: boolean,
  signalType?: string,
): boolean | SignalDetail {
  try {
    const params = config.signal_params || {};
    const signalTypeKey = signalType || 'ema_dual';
    const baseType = 'ema_dual';

    const fastVal = purpose === 'exit'
      ? ctx.resolveSignalParam(params, signalTypeKey, baseType, 'exit_ema_fast', ctx.resolveSignalParam(params, signalTypeKey, baseType, 'entry_ema_fast', '9'))
      : ctx.resolveSignalParam(params, signalTypeKey, baseType, 'entry_ema_fast', ctx.resolveSignalParam(params, signalTypeKey, baseType, 'exit_ema_fast', '9'));
    const slowVal = purpose === 'exit'
      ? ctx.resolveSignalParam(params, signalTypeKey, baseType, 'exit_ema_slow', ctx.resolveSignalParam(params, signalTypeKey, baseType, 'entry_ema_slow', '21'))
      : ctx.resolveSignalParam(params, signalTypeKey, baseType, 'entry_ema_slow', ctx.resolveSignalParam(params, signalTypeKey, baseType, 'exit_ema_slow', '21'));

    const fastPeriod = parseInt(String(fastVal || '9'), 10) || 9;
    const slowPeriod = parseInt(String(slowVal || '21'), 10) || 21;

    const maxPeriod = Math.max(fastPeriod, slowPeriod);
    const candles = passedCandles || ctx.klineStore.getRawCandles(symbol, interval);
    if (candles.length < maxPeriod + 1) {
      return { fired: false, value: candles[candles.length - 1]?.close || 0, threshold: 0, unit: 'price', metric: 'EMA Dual', description: 'Insufficient data', insufficientData: true, threshold_is_price: true };
    }

    const fastRes = ctx.calcEMAAt(candles, candles.length - 1, fastPeriod, interval, symbol);
    const slowRes = ctx.calcEMAAt(candles, candles.length - 1, slowPeriod, interval, symbol);

    if (fastRes.insufficientData || slowRes.insufficientData) {
      return { fired: false, value: candles[candles.length - 1]?.close || 0, threshold: 0, unit: 'price', metric: 'EMA Dual', description: 'Insufficient EMA data', insufficientData: true, threshold_is_price: true };
    }

    const currFast = fastRes.value;
    const currSlow = slowRes.value;

    let fired = false;
    if (purpose === 'entry') {
      if (side === 'LONG') fired = currFast > currSlow;
      else if (side === 'SHORT') fired = currFast < currSlow;
      else fired = true;
    } else {
      if (side === 'LONG') fired = currFast < currSlow;
      else if (side === 'SHORT') fired = currFast > currSlow;
      else fired = false;
    }

    const macdFilter = ctx.resolveSignalParam(params, signalTypeKey, 'ema_dual', 'ema_dual_macd_filter', false);
    const macdFilterEnabled = macdFilter === true || macdFilter === 'true';
    const { maxPullbacks } = ctx.resolvePullbackLimitConfig(params, config, signalTypeKey, 'ema_dual', 'zero_trough');
    const pullbackLimitActive = purpose !== 'exit' && maxPullbacks > 0 && (side === 'LONG' || side === 'SHORT');

    let macdRejected = false;
    let pullbackRejected = false;
    let pullbackEval: MacdPullbackEvaluation | null = null;
    let macdHistValue = 0;
    let macdFilterMeta: any = undefined;

    if ((fired || !minimal) && (macdFilterEnabled || pullbackLimitActive)) {
      const mFast = parseInt(String(ctx.resolveSignalParam(params, signalTypeKey, 'ema_dual', 'macd_fast', '12')), 10) || 12;
      const mSlow = parseInt(String(ctx.resolveSignalParam(params, signalTypeKey, 'ema_dual', 'macd_slow', '26')), 10) || 26;
      const mSig = parseInt(String(ctx.resolveSignalParam(params, signalTypeKey, 'ema_dual', 'macd_signal', '9')), 10) || 9;

      const macdRes = ctx.calculateMACD(candles, mFast, mSlow, mSig, symbol, interval);
      if (!macdRes.insufficientData && macdRes.histogram.length > 0) {
        const idx = macdRes.histogram.length - 1;
        macdHistValue = macdRes.histogram[idx];
        const prevHistVal = idx >= 1 ? macdRes.histogram[idx - 1] : 0;
        const isExit = purpose === 'exit';
        const expectPositive = isExit ? side === 'SHORT' : side !== 'SHORT';
        const isMacdAligned = expectPositive ? macdHistValue > 0 : macdHistValue < 0;

        if (macdFilterEnabled && fired) {
          if (!isExit) {
            if (side === 'SHORT' && macdHistValue >= 0) {
              fired = false;
              macdRejected = true;
            } else if (side === 'LONG' && macdHistValue <= 0) {
              fired = false;
              macdRejected = true;
            }
          } else {
            if (side === 'SHORT' && macdHistValue <= 0) {
              fired = false;
              macdRejected = true;
            } else if (side === 'LONG' && macdHistValue >= 0) {
              fired = false;
              macdRejected = true;
            }
          }
        }

        if (pullbackLimitActive) {
          pullbackEval = ctx.evaluateMacdPullbackLimitAfterEmaDual({
            symbol,
            config,
            interval,
            candles,
            histogram: macdRes.histogram,
            fastPeriod: mFast,
            slowPeriod: mSlow,
            signalPeriod: mSig,
            side,
            purpose,
            signalType: signalTypeKey,
            baseType: 'ema_dual',
            endBarIdx: idx,
            defaultMode: 'zero_trough',
            selfEmaDual: { fastPeriod, slowPeriod, useClosedOnly: false },
            allowHistoryFetch: !macdRejected,
          });
          if (pullbackEval?.exceeded && fired) {
            fired = false;
            macdRejected = true;
            pullbackRejected = true;
          } else if (pullbackEval?.searchingCross && fired) {
            fired = false;
          }
        }

        if (!minimal) {
          const gates: any[] = [];
          if (macdFilterEnabled) {
            gates.push({
              key: 'macd_hist',
              label: `MACD(${mFast}/${mSlow}/${mSig}) ${expectPositive ? '> 0 (Green)' : '< 0 (Red)'}`,
              passed: isMacdAligned,
              rejected: macdRejected && !pullbackRejected,
              value: ctx.formatAdaptiveNumber(macdHistValue, true),
            });
          }
          if (pullbackEval) {
            gates.push(pullbackEval.gate);
          }
          macdFilterMeta = {
            enabled: true,
            mode: 'ema_filter',
            macd_filter_enabled: macdFilterEnabled,
            fast: mFast,
            slow: mSlow,
            signal: mSig,
            histogram: roundTo(macdHistValue, 8),
            prev_histogram: roundTo(prevHistVal, 8),
            recent_hist: macdRes.histogram.slice(Math.max(0, idx - 5), idx + 1).map((v) => roundTo(v, 8)),
            aligned: (macdFilterEnabled ? isMacdAligned : true) && !(pullbackEval?.exceeded) && !(pullbackEval?.searchingCross),
            rejected: macdRejected || Boolean(pullbackEval?.exceeded),
            expected_sign: expectPositive ? 'positive' : 'negative',
            expected_label: expectPositive ? 'Green (+Hist)' : 'Red (-Hist)',
            ...ctx.buildPullbackFilterMeta(pullbackEval),
            gates,
          };
        }
      }
    }

    if (minimal) return fired;

    return {
      fired,
      status: fired ? 'fired' : macdRejected ? 'blocked' : 'approaching',
      rejected: macdRejected,
      value: currFast,
      threshold: currSlow,
      unit: 'price',
      metric: purpose === 'exit' ? 'Exit EMA Dual' : 'Entry EMA Dual',
      description: pullbackRejected && pullbackEval
        ? ctx.formatPullbackRejectionDescription(pullbackEval)
        : pullbackEval?.searchingCross && !macdRejected && !fired
          ? `Locating ${pullbackEval.anchorLabel} cross in extended history…`
          : macdRejected
            ? `Rejected by MACD (${ctx.formatAdaptiveNumber(macdHistValue, false)})`
            : `Fast (${fastPeriod}): ${ctx.formatAdaptiveNumber(currFast)}, Slow (${slowPeriod}): ${ctx.formatAdaptiveNumber(currSlow)}`,
      threshold_is_price: true,
      ...(macdFilterMeta ? { macd_filter: macdFilterMeta } : {}),
    };
  } catch (error) {
    ctx.logger.debug(`EMA Dual signal error: ${error instanceof Error ? error.message : String(error)}`);
    return { fired: false, value: passedCandles?.[passedCandles.length - 1]?.close || 0, threshold: 0, unit: 'error', metric: 'EMA Dual', description: 'Signal error', threshold_is_price: true };
  }
}

export function emaDualCrossSignal(
  ctx: SignalEngineContext,
  symbol: string,
  config: any,
  interval: string,
  side?: 'LONG' | 'SHORT',
  purpose: 'entry' | 'exit' = 'entry',
  passedCandles?: Candle[],
  minimal?: boolean,
  signalType?: string,
): boolean | SignalDetail {
  try {
    const params = config.signal_params || {};
    const signalTypeKey = signalType || 'ema_dual_cross';
    const baseType = 'ema_dual_cross';

    const fastVal = purpose === 'exit'
      ? ctx.resolveSignalParam(params, signalTypeKey, baseType, 'exit_ema_fast', ctx.resolveSignalParam(params, signalTypeKey, baseType, 'entry_ema_fast', '9'))
      : ctx.resolveSignalParam(params, signalTypeKey, baseType, 'entry_ema_fast', ctx.resolveSignalParam(params, signalTypeKey, baseType, 'exit_ema_fast', '9'));
    const slowVal = purpose === 'exit'
      ? ctx.resolveSignalParam(params, signalTypeKey, baseType, 'exit_ema_slow', ctx.resolveSignalParam(params, signalTypeKey, baseType, 'entry_ema_slow', '21'))
      : ctx.resolveSignalParam(params, signalTypeKey, baseType, 'entry_ema_slow', ctx.resolveSignalParam(params, signalTypeKey, baseType, 'exit_ema_slow', '21'));

    const fastPeriod = parseInt(String(fastVal || '9'), 10) || 9;
    const slowPeriod = parseInt(String(slowVal || '21'), 10) || 21;

    const maxPeriod = Math.max(fastPeriod, slowPeriod);
    const candles = passedCandles || ctx.klineStore.getRawCandles(symbol, interval);
    if (candles.length < maxPeriod + 1) {
      return { fired: false, value: candles[candles.length - 1]?.close || 0, threshold: 0, unit: 'price', metric: 'EMA Dual', description: 'Insufficient data', insufficientData: true, threshold_is_price: true };
    }

    const fastRes = ctx.calculateEMALastTwo(candles, fastPeriod, interval, symbol);
    const slowRes = ctx.calculateEMALastTwo(candles, slowPeriod, interval, symbol);

    if (!fastRes || !slowRes) {
      return { fired: false, value: candles[candles.length - 1]?.close || 0, threshold: 0, unit: 'price', metric: 'EMA Dual', description: 'Insufficient EMA data', insufficientData: true, threshold_is_price: true };
    }

    const [prevFast, currFast] = fastRes.values;
    const [prevSlow, currSlow] = slowRes.values;

    let fired = false;
    let isOnSatisfiedSide = false;

    if (purpose === 'entry') {
      if (side === 'LONG') {
        fired = prevFast <= prevSlow && currFast > currSlow;
        isOnSatisfiedSide = currFast > currSlow;
      } else if (side === 'SHORT') {
        fired = prevFast >= prevSlow && currFast < currSlow;
        isOnSatisfiedSide = currFast < currSlow;
      } else {
        fired = (prevFast <= prevSlow && currFast > currSlow) || (prevFast >= prevSlow && currFast < currSlow);
        isOnSatisfiedSide = false;
      }
    } else {
      if (side === 'LONG') {
        fired = prevFast >= prevSlow && currFast < currSlow;
        isOnSatisfiedSide = currFast < currSlow;
      } else if (side === 'SHORT') {
        fired = prevFast <= prevSlow && currFast > currSlow;
        isOnSatisfiedSide = currFast > currSlow;
      } else {
        fired = false;
        isOnSatisfiedSide = false;
      }
    }

    const isCrossEvent = fired;

    const macdFilter = ctx.resolveSignalParam(params, signalTypeKey, 'ema_dual_cross', 'ema_dual_macd_filter', false);
    const macdFilterEnabled = macdFilter === true || macdFilter === 'true';
    const { maxPullbacks } = ctx.resolvePullbackLimitConfig(params, config, signalTypeKey, 'ema_dual_cross', 'zero_trough');
    const pullbackLimitActive = purpose !== 'exit' && maxPullbacks > 0 && (side === 'LONG' || side === 'SHORT');

    let macdRejected = false;
    let pullbackRejected = false;
    let pullbackEval: MacdPullbackEvaluation | null = null;
    let macdHistValue = 0;
    let macdFilterMeta: any = undefined;

    if ((fired || !minimal) && (macdFilterEnabled || pullbackLimitActive)) {
      const mFast = parseInt(String(ctx.resolveSignalParam(params, signalTypeKey, 'ema_dual_cross', 'macd_fast', '12')), 10) || 12;
      const mSlow = parseInt(String(ctx.resolveSignalParam(params, signalTypeKey, 'ema_dual_cross', 'macd_slow', '26')), 10) || 26;
      const mSig = parseInt(String(ctx.resolveSignalParam(params, signalTypeKey, 'ema_dual_cross', 'macd_signal', '9')), 10) || 9;

      const macdRes = ctx.calculateMACD(candles, mFast, mSlow, mSig, symbol, interval);
      if (!macdRes.insufficientData && macdRes.histogram.length > 0) {
        const idx = macdRes.histogram.length - 1;
        macdHistValue = macdRes.histogram[idx];
        const prevHistVal = idx >= 1 ? macdRes.histogram[idx - 1] : 0;
        const isExit = purpose === 'exit';
        const expectPositive = isExit ? side === 'SHORT' : side !== 'SHORT';
        const isMacdAligned = expectPositive ? macdHistValue > 0 : macdHistValue < 0;

        if (macdFilterEnabled && fired) {
          if (!isExit) {
            if (side === 'SHORT' && macdHistValue >= 0) {
              fired = false;
              macdRejected = true;
            } else if (side === 'LONG' && macdHistValue <= 0) {
              fired = false;
              macdRejected = true;
            }
          } else {
            if (side === 'SHORT' && macdHistValue <= 0) {
              fired = false;
              macdRejected = true;
            } else if (side === 'LONG' && macdHistValue >= 0) {
              fired = false;
              macdRejected = true;
            }
          }
        }

        if (pullbackLimitActive) {
          const staleCrossState = isOnSatisfiedSide && !isCrossEvent;
          pullbackEval = ctx.evaluateMacdPullbackLimitAfterEmaDual({
            symbol,
            config,
            interval,
            candles,
            histogram: macdRes.histogram,
            fastPeriod: mFast,
            slowPeriod: mSlow,
            signalPeriod: mSig,
            side,
            purpose,
            signalType: signalTypeKey,
            baseType: 'ema_dual_cross',
            endBarIdx: idx,
            defaultMode: 'zero_trough',
            selfEmaDual: { fastPeriod, slowPeriod, useClosedOnly: false },
            allowHistoryFetch: !macdRejected && !staleCrossState,
          });
          if (pullbackEval?.exceeded && fired) {
            fired = false;
            macdRejected = true;
            pullbackRejected = true;
          } else if (pullbackEval?.searchingCross && fired) {
            fired = false;
          }
        }

        if (!minimal) {
          const gates: any[] = [];
          if (macdFilterEnabled) {
            gates.push({
              key: 'macd_hist',
              label: `MACD(${mFast}/${mSlow}/${mSig}) ${expectPositive ? '> 0 (Green)' : '< 0 (Red)'}`,
              passed: isMacdAligned,
              rejected: macdRejected && !pullbackRejected,
              value: ctx.formatAdaptiveNumber(macdHistValue, true),
            });
          }
          if (pullbackEval) {
            gates.push(pullbackEval.gate);
          }
          macdFilterMeta = {
            enabled: true,
            mode: 'ema_filter',
            macd_filter_enabled: macdFilterEnabled,
            fast: mFast,
            slow: mSlow,
            signal: mSig,
            histogram: roundTo(macdHistValue, 8),
            prev_histogram: roundTo(prevHistVal, 8),
            recent_hist: macdRes.histogram.slice(Math.max(0, idx - 5), idx + 1).map((v) => roundTo(v, 8)),
            aligned: (macdFilterEnabled ? isMacdAligned : true) && !(pullbackEval?.exceeded) && !(pullbackEval?.searchingCross),
            rejected: macdRejected || Boolean(pullbackEval?.exceeded),
            expected_sign: expectPositive ? 'positive' : 'negative',
            expected_label: expectPositive ? 'Green (+Hist)' : 'Red (-Hist)',
            ...ctx.buildPullbackFilterMeta(pullbackEval),
            gates,
          };
        }
      }
    }

    if (minimal) return fired;

    let status: 'approaching' | 'fired' | 'blocked' | 'stale';
    if (fired) {
      status = 'fired';
    } else if (macdRejected) {
      status = 'blocked';
    } else if (pullbackEval?.searchingCross && isCrossEvent) {
      status = 'approaching';
    } else if (isOnSatisfiedSide && !isCrossEvent) {
      status = 'stale';
    } else {
      status = 'approaching';
    }

    let description = `EMA(${fastPeriod}) crossed EMA(${slowPeriod})`;
    if (pullbackRejected && pullbackEval) {
      description = ctx.formatPullbackRejectionDescription(pullbackEval);
    } else if (pullbackEval?.searchingCross && !macdRejected && isCrossEvent) {
      description = `Locating ${pullbackEval.anchorLabel} cross in extended history…`;
    } else if (macdRejected) {
      const expectedColor = purpose === 'exit'
        ? (side === 'SHORT' ? 'Green' : 'Red')
        : (side === 'SHORT' ? 'Red' : 'Green');
      description = `EMA(${fastPeriod}) crossed EMA(${slowPeriod}), but rejected by MACD histogram (${ctx.formatAdaptiveNumber(macdHistValue, false)} is ${macdHistValue >= 0 ? 'Green' : 'Red'}, expected ${expectedColor})`;
    } else if (status === 'stale') {
      description = `EMA(${fastPeriod}) already crossed EMA(${slowPeriod}) (Fast ${ctx.formatAdaptiveNumber(currFast)} vs Slow ${ctx.formatAdaptiveNumber(currSlow)}) — doesn't pass until cross resets`;
    } else if (status === 'approaching') {
      description = `Awaiting EMA(${fastPeriod}) cross EMA(${slowPeriod}) (Fast ${ctx.formatAdaptiveNumber(currFast)} vs Slow ${ctx.formatAdaptiveNumber(currSlow)})`;
    }

    return {
      fired,
      status,
      value: roundTo(currFast, 8),
      threshold: roundTo(currSlow, 8),
      prevFast: roundTo(prevFast, 8),
      prevSlow: roundTo(prevSlow, 8),
      insufficientData: fastRes.insufficientData || slowRes.insufficientData,
      unit: 'price',
      metric: purpose === 'exit' ? 'Exit EMA Dual Cross' : 'Entry EMA Dual Cross',
      description,
      threshold_is_price: true,
      slPrice: roundTo(currSlow, 8),
      rejected: macdRejected,
      ...(macdFilterMeta ? { macd_filter: macdFilterMeta } : {}),
    };
  } catch (error) {
    ctx.logger.debug(`EMA Dual Cross signal error: ${error instanceof Error ? error.message : String(error)}`);
    return { fired: false, value: passedCandles?.[passedCandles.length - 1]?.close || 0, threshold: 0, unit: 'error', metric: 'EMA Dual', description: 'Signal error', threshold_is_price: true };
  }
}

export function emaDualCloseSignal(
  ctx: SignalEngineContext,
  symbol: string,
  config: any,
  interval: string,
  side?: 'LONG' | 'SHORT',
  purpose: 'entry' | 'exit' = 'entry',
  passedCandles?: Candle[],
  minimal?: boolean,
  signalType?: string,
): boolean | SignalDetail {
  try {
    const params = config.signal_params || {};
    const signalTypeKey = signalType || 'ema_dual_close';
    const baseType = 'ema_dual_close';

    const fastVal = purpose === 'exit'
      ? ctx.resolveSignalParam(params, signalTypeKey, baseType, 'exit_ema_fast', ctx.resolveSignalParam(params, signalTypeKey, baseType, 'entry_ema_fast', '9'))
      : ctx.resolveSignalParam(params, signalTypeKey, baseType, 'entry_ema_fast', ctx.resolveSignalParam(params, signalTypeKey, baseType, 'exit_ema_fast', '9'));
    const slowVal = purpose === 'exit'
      ? ctx.resolveSignalParam(params, signalTypeKey, baseType, 'exit_ema_slow', ctx.resolveSignalParam(params, signalTypeKey, baseType, 'entry_ema_slow', '21'))
      : ctx.resolveSignalParam(params, signalTypeKey, baseType, 'entry_ema_slow', ctx.resolveSignalParam(params, signalTypeKey, baseType, 'exit_ema_slow', '21'));

    const fastPeriod = parseInt(String(fastVal || '9'), 10) || 9;
    const slowPeriod = parseInt(String(slowVal || '21'), 10) || 21;

    const maxPeriod = Math.max(fastPeriod, slowPeriod);
    const candles = passedCandles || ctx.klineStore.getRawCandles(symbol, interval);

    if (candles.length < maxPeriod + 2) {
      return {
        fired: false,
        value: candles[candles.length - 1]?.close || 0,
        threshold: 0,
        unit: 'price',
        metric: 'EMA Dual Close',
        description: 'Insufficient candle data',
        insufficientData: true,
        threshold_is_price: true,
      };
    }

    const completedCandleIdx = candles.length - 2;
    const completedClose = candles[completedCandleIdx].close;

    const fastRes = ctx.calcEMAAt(candles, completedCandleIdx, fastPeriod, interval, symbol);
    const slowRes = ctx.calcEMAAt(candles, completedCandleIdx, slowPeriod, interval, symbol);

    const fastEma = fastRes.value;
    const slowEma = slowRes.value;

    const prevCompletedCandleIdx = completedCandleIdx - 1;
    let prevFast = fastEma;
    let prevSlow = slowEma;
    if (prevCompletedCandleIdx >= 0) {
      prevFast = ctx.calcEMAAt(candles, prevCompletedCandleIdx, fastPeriod, interval, symbol).value;
      prevSlow = ctx.calcEMAAt(candles, prevCompletedCandleIdx, slowPeriod, interval, symbol).value;
    }

    let fired = false;
    if (purpose === 'entry') {
      if (side === 'LONG') fired = fastEma > slowEma;
      else if (side === 'SHORT') fired = fastEma < slowEma;
      else fired = true;
    } else {
      if (side === 'LONG') fired = fastEma < slowEma;
      else if (side === 'SHORT') fired = fastEma > slowEma;
      else fired = false;
    }
    const closedEmaAligned = fired;

    const macdFilter = ctx.resolveSignalParam(params, signalTypeKey, 'ema_dual_close', 'ema_dual_macd_filter', false);
    const macdFilterEnabled = macdFilter === true || macdFilter === 'true';
    const { maxPullbacks } = ctx.resolvePullbackLimitConfig(params, config, signalTypeKey, 'ema_dual_close', 'zero_trough');
    const pullbackLimitActive = purpose !== 'exit' && maxPullbacks > 0 && (side === 'LONG' || side === 'SHORT');

    let macdRejected = false;
    let pullbackRejected = false;
    let pullbackEval: MacdPullbackEvaluation | null = null;
    let macdHistValue = 0;
    let macdFilterMeta: any = undefined;

    if ((fired || !minimal) && (macdFilterEnabled || pullbackLimitActive)) {
      const mFast = parseInt(String(ctx.resolveSignalParam(params, signalTypeKey, 'ema_dual_close', 'macd_fast', '12')), 10) || 12;
      const mSlow = parseInt(String(ctx.resolveSignalParam(params, signalTypeKey, 'ema_dual_close', 'macd_slow', '26')), 10) || 26;
      const mSig = parseInt(String(ctx.resolveSignalParam(params, signalTypeKey, 'ema_dual_close', 'macd_signal', '9')), 10) || 9;

      const macdRes = ctx.calculateMACD(candles, mFast, mSlow, mSig, symbol, interval);
      if (!macdRes.insufficientData && macdRes.histogram.length > 1) {
        const idx = macdRes.histogram.length - 2;
        macdHistValue = macdRes.histogram[idx];
        const prevHistVal = idx >= 1 ? macdRes.histogram[idx - 1] : 0;
        const isExit = purpose === 'exit';
        const expectPositive = isExit ? side === 'SHORT' : side !== 'SHORT';
        const isMacdAligned = expectPositive ? macdHistValue > 0 : macdHistValue < 0;

        if (macdFilterEnabled && fired) {
          if (!isExit) {
            if (side === 'SHORT' && macdHistValue >= 0) {
              fired = false;
              macdRejected = true;
            } else if (side === 'LONG' && macdHistValue <= 0) {
              fired = false;
              macdRejected = true;
            }
          } else {
            if (side === 'SHORT' && macdHistValue <= 0) {
              fired = false;
              macdRejected = true;
            } else if (side === 'LONG' && macdHistValue >= 0) {
              fired = false;
              macdRejected = true;
            }
          }
        }

        if (pullbackLimitActive) {
          pullbackEval = ctx.evaluateMacdPullbackLimitAfterEmaDual({
            symbol,
            config,
            interval,
            candles,
            histogram: macdRes.histogram,
            fastPeriod: mFast,
            slowPeriod: mSlow,
            signalPeriod: mSig,
            side,
            purpose,
            signalType: signalTypeKey,
            baseType: 'ema_dual_close',
            endBarIdx: idx,
            defaultMode: 'zero_trough',
            selfEmaDual: { fastPeriod, slowPeriod, useClosedOnly: true },
            allowHistoryFetch: !macdRejected,
          });
          if (pullbackEval?.exceeded && fired) {
            fired = false;
            macdRejected = true;
            pullbackRejected = true;
          } else if (pullbackEval?.searchingCross && fired) {
            fired = false;
          }
        }

        if (!minimal) {
          const gates: any[] = [];
          if (macdFilterEnabled) {
            gates.push({
              key: 'macd_hist',
              label: `MACD(${mFast}/${mSlow}/${mSig}) ${expectPositive ? '> 0 (Green)' : '< 0 (Red)'}`,
              passed: isMacdAligned,
              rejected: macdRejected && !pullbackRejected,
              value: ctx.formatAdaptiveNumber(macdHistValue, true),
            });
          }
          if (pullbackEval) {
            gates.push(pullbackEval.gate);
          }
          macdFilterMeta = {
            enabled: true,
            mode: 'ema_filter',
            macd_filter_enabled: macdFilterEnabled,
            fast: mFast,
            slow: mSlow,
            signal: mSig,
            histogram: roundTo(macdHistValue, 8),
            prev_histogram: roundTo(prevHistVal, 8),
            recent_hist: macdRes.histogram.slice(Math.max(0, idx - 5), idx + 1).map((v) => roundTo(v, 8)),
            aligned: (macdFilterEnabled ? isMacdAligned : true) && !(pullbackEval?.exceeded) && !(pullbackEval?.searchingCross),
            rejected: macdRejected || Boolean(pullbackEval?.exceeded),
            expected_sign: expectPositive ? 'positive' : 'negative',
            expected_label: expectPositive ? 'Green (+Hist)' : 'Red (-Hist)',
            ...ctx.buildPullbackFilterMeta(pullbackEval),
            gates,
          };
        }
      }
    }

    if (minimal) return fired;

    let description = `Last closed candle (${ctx.formatAdaptiveNumber(completedClose)}) ${fired ? 'is' : 'not'} favorably aligned with EMA(${fastPeriod}) and EMA(${slowPeriod})`;
    if (pullbackRejected && pullbackEval) {
      description = ctx.formatPullbackRejectionDescription(pullbackEval);
    } else if (pullbackEval?.searchingCross && !macdRejected && !fired) {
      description = `Locating ${pullbackEval.anchorLabel} cross in extended history…`;
    } else if (macdRejected) {
      const expectedColor = purpose === 'exit'
        ? (side === 'SHORT' ? 'Green' : 'Red')
        : (side === 'SHORT' ? 'Red' : 'Green');
      description = `Closed candle aligned with EMA(${fastPeriod}/${slowPeriod}), but rejected by MACD histogram (${ctx.formatAdaptiveNumber(macdHistValue, false)} is ${macdHistValue >= 0 ? 'Green' : 'Red'}, expected ${expectedColor})`;
    }

    const formingCandle = candles[candles.length - 1];
    const liveClose = formingCandle?.close ?? completedClose;
    const liveFastRes = ctx.calcEMAAt(candles, candles.length - 1, fastPeriod, interval, symbol);
    const liveSlowRes = ctx.calcEMAAt(candles, candles.length - 1, slowPeriod, interval, symbol);
    const liveFast = liveFastRes.value || fastEma;
    const liveSlow = liveSlowRes.value || slowEma;

    let liveEmaAligned = false;
    if (purpose === 'entry') {
      if (side === 'LONG') liveEmaAligned = liveFast > liveSlow;
      else if (side === 'SHORT') liveEmaAligned = liveFast < liveSlow;
      else liveEmaAligned = true;
    } else {
      if (side === 'LONG') liveEmaAligned = liveFast < liveSlow;
      else if (side === 'SHORT') liveEmaAligned = liveFast > liveSlow;
      else liveEmaAligned = false;
    }

    const tfUnit = String(interval || '1m').slice(-1);
    const tfNum = parseInt(String(interval || '1m').slice(0, -1), 10) || 1;
    const tfMs = tfUnit === 'm' ? tfNum * 60000 : tfUnit === 'h' ? tfNum * 3600000 : tfUnit === 'd' ? tfNum * 86400000 : tfUnit === 'w' ? tfNum * 7 * 86400000 : 60000;
    const candleCloseTs = formingCandle?.time && formingCandle.time > 1000000000000
      ? formingCandle.time + tfMs
      : undefined;
    const nowMs = Date.now();
    const trigCloseCountdownMs = candleCloseTs
      ? Math.max(0, candleCloseTs - nowMs)
      : Math.max(0, tfMs - (nowMs % tfMs));
    const candleConfirmState = closedEmaAligned
      ? 'closed_beyond'
      : (liveEmaAligned ? 'wicked_only' : 'below');

    return {
      fired,
      status: fired ? 'fired' : macdRejected ? 'blocked' : 'approaching',
      value: roundTo(fastEma, 8),
      threshold: roundTo(slowEma, 8),
      closed_value: roundTo(fastEma, 8),
      closed_threshold: roundTo(slowEma, 8),
      closed_fast: roundTo(fastEma, 8),
      closed_slow: roundTo(slowEma, 8),
      closed_close: roundTo(completedClose, 8),
      live_price: roundTo(liveFast, 8),
      live_threshold: roundTo(liveSlow, 8),
      live_fast: roundTo(liveFast, 8),
      live_slow: roundTo(liveSlow, 8),
      live_close: roundTo(liveClose, 8),
      close_wait: true,
      closed_aligned: closedEmaAligned,
      live_aligned: liveEmaAligned,
      candle_confirm_state: candleConfirmState,
      timeframe: interval,
      trig_close_countdown_ms: trigCloseCountdownMs,
      ...(candleCloseTs ? { candle_close_ts: candleCloseTs } : {}),
      insufficientData: fastRes.insufficientData || slowRes.insufficientData,
      unit: 'price',
      metric: purpose === 'exit' ? 'Exit EMA Dual Close' : 'Entry EMA Dual Close',
      description,
      threshold_is_price: true,
      slPrice: roundTo(slowEma, 8),
      rejected: macdRejected,
      prevFast: roundTo(prevFast, 8),
      prevSlow: roundTo(prevSlow, 8),
      ...(macdFilterMeta ? { macd_filter: macdFilterMeta } : {}),
    };
  } catch (error) {
    ctx.logger.debug(`EMA Dual Close signal error: ${error instanceof Error ? error.message : String(error)}`);
    return {
      fired: false,
      value: passedCandles?.[passedCandles.length - 1]?.close || 0,
      threshold: 0,
      unit: 'error',
      metric: 'EMA Dual Close',
      description: 'Signal error',
      threshold_is_price: true,
    };
  }
}

export function emaCloseSignal(
  ctx: SignalEngineContext,
  symbol: string,
  config: any,
  interval: string,
  side?: 'LONG' | 'SHORT',
  purpose: 'entry' | 'exit' = 'entry',
  passedCandles?: Candle[],
  minimal?: boolean,
  signalType?: string,
): boolean | SignalDetail {
  try {
    const params = config.signal_params || {};
    const signalTypeKey = signalType || 'ema_close';
    const baseType = 'ema_close';
    const rawPeriod = purpose === 'exit'
      ? ctx.resolveSignalParam(params, signalTypeKey, baseType, 'exit_ema_period', ctx.resolveSignalParam(params, signalTypeKey, baseType, 'ema_period', '12'))
      : ctx.resolveSignalParam(params, signalTypeKey, baseType, 'entry_ema_period', ctx.resolveSignalParam(params, signalTypeKey, baseType, 'ema_period', '12'));
    const period = parseInt(String(rawPeriod || '12'), 10) || 12;

    const candles = passedCandles || ctx.klineStore.getRawCandles(symbol, interval);
    if (candles.length < period + 2) {
      return {
        fired: false,
        value: candles[candles.length - 1]?.close || 0,
        threshold: 0,
        unit: 'price',
        metric: 'EMA Close',
        description: 'Insufficient candle data',
        insufficientData: true,
        threshold_is_price: true,
      };
    }

    const completedCandleIdx = candles.length - 2;
    const completedClose = candles[completedCandleIdx].close;

    const emaRes = ctx.calcEMAAt(candles, completedCandleIdx, period, interval, symbol);
    const ema = emaRes.value;

    let fired = false;
    if (purpose === 'entry') {
      if (side === 'LONG') fired = completedClose > ema;
      else if (side === 'SHORT') fired = completedClose < ema;
      else fired = true;
    } else {
      if (side === 'LONG') fired = completedClose < ema;
      else if (side === 'SHORT') fired = completedClose > ema;
      else fired = false;
    }

    if (minimal) return fired;

    const formingCandle = candles[candles.length - 1];
    const liveClose = formingCandle?.close ?? completedClose;
    const liveEmaRes = ctx.calcEMAAt(candles, candles.length - 1, period, interval, symbol);
    const liveEma = liveEmaRes.value || ema;

    let liveAligned = false;
    if (purpose === 'entry') {
      if (side === 'LONG') liveAligned = liveClose > liveEma;
      else if (side === 'SHORT') liveAligned = liveClose < liveEma;
      else liveAligned = true;
    } else {
      if (side === 'LONG') liveAligned = liveClose < liveEma;
      else if (side === 'SHORT') liveAligned = liveClose > liveEma;
      else liveAligned = false;
    }

    const tfUnit = String(interval || '1m').slice(-1);
    const tfNum = parseInt(String(interval || '1m').slice(0, -1), 10) || 1;
    const tfMs = tfUnit === 'm' ? tfNum * 60000 : tfUnit === 'h' ? tfNum * 3600000 : tfUnit === 'd' ? tfNum * 86400000 : tfUnit === 'w' ? tfNum * 7 * 86400000 : 60000;
    const candleCloseTs = formingCandle?.time && formingCandle.time > 1000000000000
      ? formingCandle.time + tfMs
      : undefined;
    const nowMs = Date.now();
    const trigCloseCountdownMs = candleCloseTs
      ? Math.max(0, candleCloseTs - nowMs)
      : Math.max(0, tfMs - (nowMs % tfMs));
    const candleConfirmState = fired
      ? 'closed_beyond'
      : (liveAligned ? 'wicked_only' : 'below');

    return {
      fired,
      status: fired ? 'fired' : 'approaching',
      value: roundTo(completedClose, 8),
      closed_value: roundTo(completedClose, 8),
      threshold: roundTo(ema, 8),
      closed_threshold: roundTo(ema, 8),
      live_price: roundTo(liveClose, 8),
      live_threshold: roundTo(liveEma, 8),
      close_wait: true,
      closed_aligned: fired,
      live_aligned: liveAligned,
      candle_confirm_state: candleConfirmState,
      timeframe: interval,
      trig_close_countdown_ms: trigCloseCountdownMs,
      ...(candleCloseTs ? { candle_close_ts: candleCloseTs } : {}),
      insufficientData: emaRes.insufficientData,
      unit: 'price',
      metric: purpose === 'exit' ? 'Exit EMA Close' : 'Entry EMA Close',
      description: `Last closed candle (${ctx.formatAdaptiveNumber(completedClose)}) ${fired ? 'is' : 'not'} favorably aligned with EMA(${period})`,
      threshold_is_price: true,
      slPrice: roundTo(ema, 8),
    };
  } catch (error) {
    ctx.logger.debug(`EMA Close signal error: ${error instanceof Error ? error.message : String(error)}`);
    return {
      fired: false,
      value: passedCandles?.[passedCandles.length - 1]?.close || 0,
      threshold: 0,
      unit: 'error',
      metric: 'EMA Close',
      description: 'Signal error',
      threshold_is_price: true,
    };
  }
}
