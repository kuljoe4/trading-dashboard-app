import { Candle } from './kline_store.service';
import { SessionConfig } from '../models/SessionConfig';
import { roundTo } from '../lib/math';
import {
  EfficiencyRatioMode,
  NoiseBandAnchor,
  NoiseBandVolMethod,
  NoiseBandMode,
} from './efficiency-noise.util';
import {
  computeADX,
  computeChoppinessIndex,
  computeEmaSlope,
  computeAtrPercentile,
  computeRelativeVolume,
  computeMomentumPullback,
  computeVwapFilter,
} from './regime-pullback.util';
import {
  computeBnfDeviation,
  computeBnfMaExit,
  BnfMarketRegime,
  BnfVolatilityTier,
} from './bnf-mean-reversion.util';
import {
  computeMaCompression,
  MaCompressionType,
} from './ma-compression.util';
import { SignalDetail, SignalEngineContext } from './signal-engine.types';
import { parseIntervalToMs } from './macd_pullback_limit';

export function knifeCatchSignal(
  ctx: SignalEngineContext,
  symbol: string,
  config: any,
  interval: string,
  side: 'LONG' | 'SHORT' = 'LONG',
  _purpose: 'entry' | 'exit' = 'entry',
  candles?: Candle[],
  minimal = false,
  signalType = 'knife_catch',
): boolean | SignalDetail {
  const klines = candles || ctx.klineStore.getRawCandles(symbol, interval);
  const len = klines.length;

  if (len < 3) {
    if (minimal) return false;
    return { fired: false, value: 0, threshold: 0, unit: '%', metric: 'ROC', description: 'Insufficient data' };
  }

  const params = config.signal_params || {};
  const rocThreshold = parseFloat(String(ctx.resolveSignalParam(params, signalType, 'knife_catch', 'knife_roc_threshold', '2.0')));
  const wickPctThreshold = parseFloat(String(ctx.resolveSignalParam(params, signalType, 'knife_catch', 'knife_wick_pct', '30.0')));
  const lookback = parseInt(String(ctx.resolveSignalParam(params, signalType, 'knife_catch', 'knife_lookback', '3')), 10);

  const curr = klines[len - 1];
  const prevIndex = Math.max(0, len - 1 - lookback);
  const baseCandle = klines[prevIndex];

  if (!baseCandle || baseCandle.close <= 0) {
    if (minimal) return false;
    return { fired: false, value: 0, threshold: rocThreshold, unit: '%', metric: 'ROC', description: 'Invalid candle data' };
  }

  const roc = Math.abs((curr.close - baseCandle.close) / baseCandle.close) * 100;
  const range = curr.high - curr.low;
  let wickPct = 0;

  if (range > 0) {
    const lowerWick = Math.min(curr.open, curr.close) - curr.low;
    const upperWick = curr.high - Math.max(curr.open, curr.close);
    wickPct = side === 'LONG' ? (lowerWick / range) * 100 : (upperWick / range) * 100;
  }

  const fired = roc >= rocThreshold && wickPct >= wickPctThreshold;

  if (minimal) return fired;

  return {
    fired,
    value: roundTo(roc, 2),
    threshold: rocThreshold,
    unit: '%',
    metric: 'ROC %',
    wick_pct: roundTo(wickPct, 1),
    wick_threshold: wickPctThreshold,
    roc_passed: roc >= rocThreshold,
    wick_passed: wickPct >= wickPctThreshold,
    lookback,
    description: fired
      ? `Knife Catch triggered: ROC ${roc.toFixed(2)}% >= ${rocThreshold}%, Wick ${wickPct.toFixed(1)}% >= ${wickPctThreshold}%`
      : `ROC ${roc.toFixed(2)}% / Wick ${wickPct.toFixed(1)}%`,
  };
}

export function supertrendSignal(
  ctx: SignalEngineContext,
  symbol: string,
  config: any,
  interval: string,
  side?: 'LONG' | 'SHORT',
  purpose?: 'entry' | 'exit',
  passedCandles?: Candle[],
  minimal?: boolean,
  _signalType?: string,
  trade?: any,
): boolean | SignalDetail {
  try {
    const params = config.signal_params || {};
    const period = parseInt(
      params.supertrend_period !== undefined && params.supertrend_period !== null && params.supertrend_period !== ''
        ? String(params.supertrend_period)
        : '10',
      10,
    );
    const multiplier = parseFloat(
      params.supertrend_multiplier !== undefined && params.supertrend_multiplier !== null && params.supertrend_multiplier !== ''
        ? String(params.supertrend_multiplier)
        : '3',
    );
    const mode = params.supertrend_mode || 'trend';

    const candles = passedCandles || ctx.klineStore.getRawCandles(symbol, interval);

    if (candles.length < period + 5) {
      return {
        fired: false,
        value: candles[candles.length - 1]?.close || 0,
        threshold: 0,
        unit: 'price',
        metric: 'Supertrend',
        description: 'Insufficient candle data',
        insufficientData: true,
        threshold_is_price: true,
      };
    }

    const { supertrend, direction, insufficientData } = ctx.calculateSupertrend(
      candles,
      period,
      multiplier,
      symbol,
      interval,
    );

    const completedCandleIdx = candles.length - 2;
    const currClose = candles[completedCandleIdx].close;
    const currST = supertrend[completedCandleIdx];
    const currDir = direction[completedCandleIdx];
    const prevDir = direction[completedCandleIdx - 1];

    let fired = false;
    let description = '';
    let awaitingPostEntryFlip = false;

    const isExit = purpose === 'exit';

    if (side === 'LONG') {
      if (isExit) {
        if (mode === 'crossover') {
          fired = prevDir === 'up' && currDir === 'down';
          description = fired ? 'Exit Supertrend crossed bearish (trend reversal)' : 'No bearish crossover for exit';
        } else {
          fired = currDir === 'down';
          description = fired ? 'Exit Supertrend is bearish (trend reversal)' : 'Supertrend is still bullish';
        }
      } else {
        if (mode === 'crossover') {
          fired = prevDir === 'down' && currDir === 'up';
          description = fired ? 'Supertrend crossed bullish (uptrend began)' : 'No bullish crossover';
        } else {
          fired = currDir === 'up';
          description = fired ? 'Supertrend is bullish' : 'Supertrend is bearish';
        }
      }
    } else if (side === 'SHORT') {
      if (isExit) {
        if (mode === 'crossover') {
          fired = prevDir === 'down' && currDir === 'up';
          description = fired ? 'Exit Supertrend crossed bullish (trend reversal)' : 'No bullish crossover for exit';
        } else {
          fired = currDir === 'up';
          description = fired ? 'Exit Supertrend is bullish (trend reversal)' : 'Supertrend is still bearish';
        }
      } else {
        if (mode === 'crossover') {
          fired = prevDir === 'up' && currDir === 'down';
          description = fired ? 'Supertrend crossed bearish (downtrend began)' : 'No bearish crossover';
        } else {
          fired = currDir === 'down';
          description = fired ? 'Supertrend is bearish' : 'Supertrend is bullish';
        }
      }
    }

    // In trend mode, do not immediately exit a newly opened trade purely because
    // the completed candle Supertrend was already opposing the entry direction.
    if (isExit && mode !== 'crossover' && fired && trade) {
      const entryTs = trade.entry_ts instanceof Date
        ? trade.entry_ts.getTime()
        : (typeof trade.entry_ts === 'number'
          ? trade.entry_ts
          : (trade.entry_ts ? new Date(trade.entry_ts).getTime() : 0));
      const completedCandleTime = Number(candles[completedCandleIdx]?.time);
      if (Number.isFinite(entryTs) && entryTs > 0 && Number.isFinite(completedCandleTime) && completedCandleTime > 0) {
        const tfMs = parseIntervalToMs(interval);
        const adverseDir = side === 'LONG' ? 'down' : 'up';
        const favorableDir = side === 'LONG' ? 'up' : 'down';
        if (completedCandleTime + tfMs <= entryTs) {
          fired = false;
          awaitingPostEntryFlip = true;
          description = side === 'LONG'
            ? 'Supertrend was already bearish before entry — awaiting post-entry reversal'
            : 'Supertrend was already bullish before entry — awaiting post-entry reversal';
        } else {
          let priorIdx = -1;
          for (let i = completedCandleIdx; i >= 0; i--) {
            const cTime = Number(candles[i]?.time);
            if (Number.isFinite(cTime) && cTime + tfMs <= entryTs) {
              priorIdx = i;
              break;
            }
          }
          if (priorIdx >= 0 && direction[priorIdx] === adverseDir) {
            let sawFavorableSinceEntry = false;
            for (let i = priorIdx + 1; i <= completedCandleIdx; i++) {
              if (direction[i] === favorableDir) {
                sawFavorableSinceEntry = true;
                break;
              }
            }
            if (!sawFavorableSinceEntry) {
              fired = false;
              awaitingPostEntryFlip = true;
              description = side === 'LONG'
                ? 'Supertrend was already bearish at entry — awaiting bullish alignment/reversal'
                : 'Supertrend was already bullish at entry — awaiting bearish alignment/reversal';
            }
          }
        }
      }
    }

    if (minimal) return fired;

    const liveClose = candles[candles.length - 1]?.close ?? currClose;
    const wantUp = isExit ? side === 'SHORT' : side === 'LONG';
    const closedAligned = wantUp ? currDir === 'up' : currDir === 'down';
    const staleCross = mode === 'crossover' && !fired && closedAligned;

    return {
      fired,
      status: fired ? 'fired' : staleCross ? 'stale' : 'approaching',
      value: roundTo(currClose, 8),
      closed_value: roundTo(currClose, 8),
      live_price: roundTo(liveClose, 8),
      threshold: roundTo(currST, 8),
      insufficientData,
      unit: 'price',
      metric: purpose === 'exit' ? 'Exit Supertrend' : 'Supertrend',
      description,
      threshold_is_price: true,
      slPrice: roundTo(currST, 8),
      supertrend_meta: {
        mode,
        period,
        multiplier,
        direction: currDir,
        prev_direction: prevDir,
        closed_aligned: closedAligned,
        live_aligned: wantUp ? liveClose > currST : liveClose < currST,
        stale_cross: staleCross,
        ...(awaitingPostEntryFlip ? { awaiting_post_entry_flip: true } : {}),
      },
    };
  } catch (error) {
    ctx.logger.debug(`Supertrend signal error: ${error instanceof Error ? error.message : String(error)}`);
    return {
      fired: false,
      value: passedCandles?.[passedCandles.length - 1]?.close || 0,
      threshold: 0,
      unit: 'price',
      metric: 'Supertrend',
      description: 'Signal error',
      threshold_is_price: true,
    };
  }
}

export function htfBreakoutSignal(
  ctx: SignalEngineContext,
  symbol: string,
  config: any,
  interval: string,
  side: 'LONG' | 'SHORT' = 'LONG',
  purpose: 'entry' | 'exit' = 'entry',
  passedCandles?: Candle[],
  minimal = false,
  signalType = 'htf_breakout',
): boolean | SignalDetail {
  try {
    const params = config.signal_params || {};
    const baseType = signalType.startsWith('prev_day_breakout') ? 'prev_day_breakout' : 'htf_breakout';

    const refTf = String(
      ctx.resolveSignalParam(params, signalType, baseType, 'htf_breakout_ref_timeframe', config.htf_breakout_ref_timeframe || '1d'),
    );
    const trigTfConfig = String(
      ctx.resolveSignalParam(params, signalType, baseType, 'htf_breakout_trigger_timeframe', config.htf_breakout_trigger_timeframe || '1h'),
    );
    const effectiveTrigTf = (trigTfConfig === 'default' || !trigTfConfig) ? interval : trigTfConfig;

    const lookbackVal = ctx.resolveSignalParam(params, signalType, baseType, 'htf_breakout_lookback', config.htf_breakout_lookback ?? 1);
    const lookback = Math.max(1, parseInt(String(lookbackVal), 10) || 1);

    const mode = String(
      ctx.resolveSignalParam(params, signalType, baseType, 'htf_breakout_mode', config.htf_breakout_mode || 'close_break'),
    );

    const refLevelType = String(
      ctx.resolveSignalParam(params, signalType, baseType, 'htf_breakout_reference_level', config.htf_breakout_reference_level || 'high_low'),
    );

    const bufferPct = Math.max(0, parseFloat(String(
      ctx.resolveSignalParam(params, signalType, baseType, 'htf_breakout_buffer_pct', config.htf_breakout_buffer_pct ?? 0),
    )) || 0);

    const maxExpansionPct = Math.max(0, parseFloat(String(
      ctx.resolveSignalParam(params, signalType, baseType, 'htf_breakout_max_expansion_pct', config.htf_breakout_max_expansion_pct ?? 0),
    )) || 0);

    const btCandlesByInterval: Map<string, Candle[]> | undefined = (config as any)?._bt_candles_by_interval;
    const refCandles = btCandlesByInterval
      ? (btCandlesByInterval.get(refTf) || [])
      : ctx.klineStore.getRawCandles(symbol, refTf);
    if (!refCandles || refCandles.length < lookback + 1) {
      if (minimal) return false;
      return {
        fired: false,
        value: 0,
        threshold: 0,
        unit: 'price',
        metric: 'HTF Breakout',
        description: `Insufficient ${refTf} reference data (${refCandles ? refCandles.length : 0}/${lookback + 1} candles)`,
        insufficientData: true,
        threshold_is_price: true,
      };
    }

    const trigCandles = btCandlesByInterval
      ? (btCandlesByInterval.get(effectiveTrigTf) || (effectiveTrigTf === interval ? passedCandles : []) || [])
      : ((passedCandles && effectiveTrigTf === interval)
        ? passedCandles
        : ctx.klineStore.getRawCandles(symbol, effectiveTrigTf));

    const minTrigCandles = mode === 'closed_candle_confirm' ? 2 : 1;
    if (!trigCandles || trigCandles.length < minTrigCandles) {
      if (minimal) return false;
      return {
        fired: false,
        value: 0,
        threshold: 0,
        unit: 'price',
        metric: 'HTF Breakout',
        description: `Insufficient ${effectiveTrigTf} trigger data (${trigCandles ? trigCandles.length : 0}/${minTrigCandles} candles)`,
        insufficientData: true,
        threshold_is_price: true,
      };
    }

    const completedRefEnd = refCandles.length - 1;
    const completedRefStart = Math.max(0, completedRefEnd - lookback);

    let refHigh = -Infinity;
    let refLow = Infinity;
    let refBodyHigh = -Infinity;
    let refBodyLow = Infinity;
    let refClose = 0;

    for (let i = completedRefStart; i < completedRefEnd; i++) {
      const c = refCandles[i];
      if (c.high > refHigh) refHigh = c.high;
      if (c.low < refLow) refLow = c.low;
      const bH = Math.max(c.open, c.close);
      const bL = Math.min(c.open, c.close);
      if (bH > refBodyHigh) refBodyHigh = bH;
      if (bL < refBodyLow) refBodyLow = bL;
      refClose = c.close;
    }

    let targetRefHigh = refHigh;
    let targetRefLow = refLow;
    if (refLevelType === 'open_close_body') {
      targetRefHigh = refBodyHigh;
      targetRefLow = refBodyLow;
    } else if (refLevelType === 'close_only') {
      targetRefHigh = refClose;
      targetRefLow = refClose;
    }

    const formingCandle = trigCandles[trigCandles.length - 1];
    const evalCandle = (mode === 'closed_candle_confirm')
      ? trigCandles[trigCandles.length - 2]
      : formingCandle;

    const currentPrice = evalCandle.close;
    const currentHigh = evalCandle.high;
    const currentLow = evalCandle.low;
    const livePrice = formingCandle ? formingCandle.close : currentPrice;
    const liveHigh = formingCandle ? Math.max(currentHigh, formingCandle.high) : currentHigh;
    const liveLow = formingCandle ? Math.min(currentLow, formingCandle.low) : currentLow;

    const targetSpan = targetRefHigh > targetRefLow ? (targetRefHigh - targetRefLow) : 0;
    const wickSpan = refHigh > refLow ? (refHigh - refLow) : 0;
    const refCandleSpan = targetSpan > 0 ? targetSpan : wickSpan;

    let fired = false;
    let rejected = false;
    let thresholdPrice = 0;
    let expansionCapPrice: number | null = null;
    let effectiveMaxExpPct: number | null = null;
    let candleConfirmState: 'closed_beyond' | 'wicked_only' | 'below' = 'below';
    let description = '';
    const isExit = purpose === 'exit';
    const wantUpperRef = isExit ? side === 'SHORT' : side === 'LONG';
    const activeRefForDist = wantUpperRef ? targetRefHigh : targetRefLow;
    const rawRefRangePct = activeRefForDist > 0 && refCandleSpan > 0
      ? (refCandleSpan / activeRefForDist) * 100
      : 0;
    const refRangePct = rawRefRangePct > 0 ? roundTo(rawRefRangePct, 4) : 0;

    if (side === 'LONG') {
      const bufferAmount = (bufferPct > 0) ? targetRefHigh * (bufferPct / 100) : 0;
      thresholdPrice = targetRefHigh + bufferAmount;
      if (maxExpansionPct > 0 && !isExit && refCandleSpan > 0 && targetRefHigh > 0) {
        effectiveMaxExpPct = roundTo((refCandleSpan / targetRefHigh) * maxExpansionPct, 6);
        expansionCapPrice = targetRefHigh + refCandleSpan * (maxExpansionPct / 100);
      }

      if (!isExit) {
        if (mode === 'wick_break') {
          fired = currentHigh > thresholdPrice;
          candleConfirmState = currentPrice > thresholdPrice ? 'closed_beyond' : (currentHigh > thresholdPrice ? 'wicked_only' : 'below');
        } else if (mode === 'closed_candle_confirm') {
          fired = currentPrice > thresholdPrice;
          if (currentPrice > thresholdPrice) {
            candleConfirmState = 'closed_beyond';
          } else if (liveHigh > thresholdPrice || livePrice > thresholdPrice) {
            candleConfirmState = 'wicked_only';
          } else {
            candleConfirmState = 'below';
          }
        } else {
          fired = currentPrice > thresholdPrice;
          candleConfirmState = currentPrice > thresholdPrice ? 'closed_beyond' : (currentHigh > thresholdPrice ? 'wicked_only' : 'below');
        }

        if (expansionCapPrice !== null && (currentPrice > expansionCapPrice || livePrice > expansionCapPrice)) {
          const effLabel = effectiveMaxExpPct !== null
            ? (effectiveMaxExpPct < 0.01 ? effectiveMaxExpPct.toFixed(4) : effectiveMaxExpPct.toFixed(2))
            : String(maxExpansionPct);
          const refLabel = refRangePct.toFixed(2);
          if (fired) {
            fired = false;
            rejected = true;
            description = `Rejected: price ${currentPrice.toFixed(4)} expanded > ${effLabel}% (${maxExpansionPct}% of ${refLabel}% ${refTf} range) above ${refTf} level (${expansionCapPrice.toFixed(4)})`;
          } else if (livePrice > expansionCapPrice) {
            rejected = true;
          }
        }

        if (fired && !description) {
          description = `${effectiveTrigTf} candle (${mode === 'wick_break' ? 'high' : 'close'} ${mode === 'wick_break' ? currentHigh.toFixed(4) : currentPrice.toFixed(4)}) breached prev ${lookback === 1 ? '' : lookback + ' '}${refTf} high (${targetRefHigh.toFixed(4)})`;
        } else if (!description) {
          description = `Monitoring ${effectiveTrigTf} close (${livePrice.toFixed(4)}) vs prev ${refTf} high (${targetRefHigh.toFixed(4)})`;
        }
      } else {
        thresholdPrice = targetRefLow;
        fired = currentPrice < targetRefLow;
        candleConfirmState = fired ? 'closed_beyond' : (liveLow < targetRefLow ? 'wicked_only' : 'below');
        description = fired
          ? `Exit: ${effectiveTrigTf} candle dropped below prev ${refTf} level (${targetRefLow.toFixed(4)})`
          : `Holding above prev ${refTf} level (${targetRefLow.toFixed(4)})`;
      }
    } else {
      const bufferAmount = (bufferPct > 0) ? targetRefLow * (bufferPct / 100) : 0;
      thresholdPrice = targetRefLow - bufferAmount;
      if (maxExpansionPct > 0 && !isExit && refCandleSpan > 0 && targetRefLow > 0) {
        effectiveMaxExpPct = roundTo((refCandleSpan / targetRefLow) * maxExpansionPct, 6);
        expansionCapPrice = targetRefLow - refCandleSpan * (maxExpansionPct / 100);
      }

      if (!isExit) {
        if (mode === 'wick_break') {
          fired = currentLow < thresholdPrice;
          candleConfirmState = currentPrice < thresholdPrice ? 'closed_beyond' : (currentLow < thresholdPrice ? 'wicked_only' : 'below');
        } else if (mode === 'closed_candle_confirm') {
          fired = currentPrice < thresholdPrice;
          if (currentPrice < thresholdPrice) {
            candleConfirmState = 'closed_beyond';
          } else if (liveLow < thresholdPrice || livePrice < thresholdPrice) {
            candleConfirmState = 'wicked_only';
          } else {
            candleConfirmState = 'below';
          }
        } else {
          fired = currentPrice < thresholdPrice;
          candleConfirmState = currentPrice < thresholdPrice ? 'closed_beyond' : (currentLow < thresholdPrice ? 'wicked_only' : 'below');
        }

        if (expansionCapPrice !== null && (currentPrice < expansionCapPrice || livePrice < expansionCapPrice)) {
          const effLabel = effectiveMaxExpPct !== null
            ? (effectiveMaxExpPct < 0.01 ? effectiveMaxExpPct.toFixed(4) : effectiveMaxExpPct.toFixed(2))
            : String(maxExpansionPct);
          const refLabel = refRangePct.toFixed(2);
          if (fired) {
            fired = false;
            rejected = true;
            description = `Rejected: price ${currentPrice.toFixed(4)} expanded > ${effLabel}% (${maxExpansionPct}% of ${refLabel}% ${refTf} range) below ${refTf} level (${expansionCapPrice.toFixed(4)})`;
          } else if (livePrice < expansionCapPrice) {
            rejected = true;
          }
        }

        if (fired && !description) {
          description = `${effectiveTrigTf} candle (${mode === 'wick_break' ? 'low' : 'close'} ${mode === 'wick_break' ? currentLow.toFixed(4) : currentPrice.toFixed(4)}) broke below prev ${lookback === 1 ? '' : lookback + ' '}${refTf} low (${targetRefLow.toFixed(4)})`;
        } else if (!description) {
          description = `Monitoring ${effectiveTrigTf} close (${livePrice.toFixed(4)}) vs prev ${refTf} low (${targetRefLow.toFixed(4)})`;
        }
      } else {
        thresholdPrice = targetRefHigh;
        fired = currentPrice > targetRefHigh;
        candleConfirmState = fired ? 'closed_beyond' : (liveHigh > targetRefHigh ? 'wicked_only' : 'below');
        description = fired
          ? `Exit: ${effectiveTrigTf} candle rose above prev ${refTf} level (${targetRefHigh.toFixed(4)})`
          : `Holding below prev ${refTf} level (${targetRefHigh.toFixed(4)})`;
      }
    }

    if (minimal) return fired;

    const slPrice = side === 'LONG' ? targetRefLow : targetRefHigh;
    const tfUnit = effectiveTrigTf.slice(-1);
    const tfNum = parseInt(effectiveTrigTf.slice(0, -1), 10) || 1;
    const tfMs = tfUnit === 'm' ? tfNum * 60000 : tfUnit === 'h' ? tfNum * 3600000 : tfUnit === 'd' ? tfNum * 86400000 : 3600000;
    const trigCloseCountdownMs = Math.max(0, tfMs - (Date.now() % tfMs));
    const expansionPct = side === 'LONG'
      ? ((livePrice - targetRefHigh) / targetRefHigh) * 100
      : ((targetRefLow - livePrice) / targetRefLow) * 100;

    return {
      fired,
      rejected,
      value: roundTo(livePrice, 8),
      closed_value: roundTo(currentPrice, 8),
      threshold: roundTo(thresholdPrice, 8),
      ref_high: roundTo(targetRefHigh, 8),
      ref_low: roundTo(targetRefLow, 8),
      pattern_high: roundTo(targetRefHigh, 8),
      pattern_low: roundTo(targetRefLow, 8),
      buffer_pct: bufferPct,
      breakout_level: roundTo(thresholdPrice, 8),
      max_expansion_pct: maxExpansionPct,
      effective_max_expansion_pct: effectiveMaxExpPct !== null ? roundTo(effectiveMaxExpPct, 6) : null,
      ref_range_pct: refRangePct,
      expansion_cap: expansionCapPrice !== null ? roundTo(expansionCapPrice, 8) : null,
      live_price: roundTo(livePrice, 8),
      candle_high: roundTo(liveHigh, 8),
      candle_low: roundTo(liveLow, 8),
      candle_confirm_state: candleConfirmState,
      trig_close_countdown_ms: trigCloseCountdownMs,
      slPrice: roundTo(slPrice, 8),
      unit: 'price',
      metric: 'HTF Breakout',
      description,
      threshold_is_price: true,
      ref_timeframe: refTf,
      trigger_timeframe: effectiveTrigTf,
      mode,
      lookback,
      reference_level: refLevelType,
      expansion_pct: roundTo(expansionPct, 8),
    };
  } catch (error) {
    ctx.logger.debug(`HTF Breakout signal error: ${error instanceof Error ? error.message : String(error)}`);
    return {
      fired: false,
      value: passedCandles?.[passedCandles.length - 1]?.close || 0,
      threshold: 0,
      unit: 'price',
      metric: 'HTF Breakout',
      description: 'Signal error',
      threshold_is_price: true,
    };
  }
}

export function triggerCandleExitSignal(
  ctx: SignalEngineContext,
  symbol: string,
  config: SessionConfig,
  interval: string = '1h',
  side: 'LONG' | 'SHORT' = 'LONG',
  _purpose: 'entry' | 'exit' = 'exit',
  candles?: Candle[],
  minimal: boolean = false,
  signalType: string = 'trigger_candle_exit',
  trade?: any,
): boolean | SignalDetail {
  const activeTrade = trade || (config as any)._active_trade;
  if (!activeTrade) {
    if (minimal) return false;
    return {
      fired: false,
      value: 0,
      threshold: 0,
      unit: 'price',
      metric: 'Trigger Candle Exit',
      label: side === 'LONG' ? 'Trigger Candle Low' : 'Trigger Candle High',
      description: 'No active trade context available for trigger candle exit',
      threshold_is_price: true,
    };
  }

  const params = config.signal_params || {};
  const baseType = 'trigger_candle_exit';

  const nVal = ctx.resolveSignalParam(params, signalType, baseType, 'trigger_candle_exit_n', config.trigger_candle_exit_n ?? 0);
  const n = Math.max(0, parseInt(String(nVal), 10) || 0);

  const offsetMode = ctx.resolveSignalParam(params, signalType, baseType, 'trigger_candle_exit_offset_mode', config.trigger_candle_exit_offset_mode || 'prev_and_next');
  const evalMode = ctx.resolveSignalParam(params, signalType, baseType, 'trigger_candle_exit_mode', config.trigger_candle_exit_mode || 'close');
  const bufferPctVal = ctx.resolveSignalParam(params, signalType, baseType, 'trigger_candle_exit_buffer_pct', config.trigger_candle_exit_buffer_pct ?? 0);
  const bufferPct = Math.max(0, parseFloat(String(bufferPctVal)) || 0);

  const configuredTf = ctx.resolveSignalParam(params, signalType, baseType, 'trigger_candle_exit_timeframe', config.trigger_candle_exit_timeframe || 'default');
  const targetTf = (configuredTf && configuredTf !== 'default')
    ? configuredTf
    : (activeTrade.trigger_candle_timeframe || config.htf_breakout_trigger_timeframe || interval || '1h');

  const btCandlesByInterval: Map<string, Candle[]> | undefined = (config as any)?._bt_candles_by_interval;
  const tfCandles = btCandlesByInterval
    ? (btCandlesByInterval.get(targetTf) || (targetTf === interval ? candles : []) || [])
    : ((targetTf === interval && candles && candles.length > 0)
      ? candles
      : (ctx.klineStore ? ctx.klineStore.getRawCandles(symbol, targetTf) : (candles || [])));

  if (!tfCandles || tfCandles.length < 1) {
    if (minimal) return false;
    return {
      fired: false,
      insufficientData: true,
      value: 0,
      threshold: 0,
      unit: 'price',
      metric: 'Trigger Candle Exit',
      label: side === 'LONG' ? 'Trigger Candle Low' : 'Trigger Candle High',
      description: `Insufficient klines for ${symbol} on ${targetTf}`,
      threshold_is_price: true,
    };
  }

  let boundaryPrice = side === 'LONG' ? activeTrade.trigger_candle_low : activeTrade.trigger_candle_high;
  const triggerTs = activeTrade.trigger_candle_time || (activeTrade.entry_ts instanceof Date ? activeTrade.entry_ts.getTime() : (activeTrade.entry_ts ? new Date(activeTrade.entry_ts).getTime() : 0));

  if (triggerTs > 0 && tfCandles.length > 0) {
    let triggerIdx = -1;
    for (let i = tfCandles.length - 1; i >= 0; i--) {
      if (tfCandles[i].time <= triggerTs) {
        triggerIdx = i;
        break;
      }
    }

    if (triggerIdx >= 0) {
      let startIdx = triggerIdx;
      let endIdx = triggerIdx;

      if (offsetMode === 'prev_only') {
        startIdx = Math.max(0, triggerIdx - n);
        endIdx = triggerIdx;
      } else if (offsetMode === 'next_only') {
        startIdx = triggerIdx;
        endIdx = Math.min(tfCandles.length - 1, triggerIdx + n);
      } else {
        startIdx = Math.max(0, triggerIdx - n);
        endIdx = Math.min(tfCandles.length - 1, triggerIdx + n);
      }

      const windowSlice = tfCandles.slice(startIdx, endIdx + 1);
      if (windowSlice.length > 0) {
        if (side === 'LONG') {
          boundaryPrice = Math.min(...windowSlice.map((c) => c.low));
        } else {
          boundaryPrice = Math.max(...windowSlice.map((c) => c.high));
        }
      }
    }
  }

  if (boundaryPrice === undefined || boundaryPrice <= 0 || isNaN(boundaryPrice)) {
    boundaryPrice = Number(activeTrade.entry_price);
  }

  let effectiveBoundary = boundaryPrice;
  if (bufferPct > 0) {
    if (side === 'LONG') {
      effectiveBoundary = boundaryPrice * (1 - bufferPct / 100);
    } else {
      effectiveBoundary = boundaryPrice * (1 + bufferPct / 100);
    }
  }

  const evalCandle = tfCandles[tfCandles.length - 1];
  const evalPrice = evalMode === 'wick'
    ? (side === 'LONG' ? evalCandle.low : evalCandle.high)
    : evalCandle.close;

  const fired = side === 'LONG' ? evalPrice < effectiveBoundary : evalPrice > effectiveBoundary;

  if (minimal) return fired;

  const opStr = side === 'LONG' ? '<' : '>';
  const labelStr = side === 'LONG' ? 'Trigger Candle Low' : 'Trigger Candle High';
  const desc = fired
    ? `Exit: ${targetTf} candle ${evalMode} (${evalPrice.toFixed(4)}) ${opStr} boundary (${effectiveBoundary.toFixed(4)}) [N=${n}, ${offsetMode}]`
    : `Holding: ${targetTf} candle ${evalMode} (${evalPrice.toFixed(4)}) within boundary (${effectiveBoundary.toFixed(4)})`;

  return {
    fired,
    value: roundTo(evalPrice, 8),
    threshold: roundTo(effectiveBoundary, 8),
    unit: 'price',
    metric: 'Trigger Candle Exit',
    label: labelStr,
    description: desc,
    threshold_is_price: true,
    details: {
      eval_price: evalPrice,
      boundary_price: effectiveBoundary,
      raw_boundary: boundaryPrice,
      trigger_candle_low: activeTrade.trigger_candle_low,
      trigger_candle_high: activeTrade.trigger_candle_high,
      trigger_candle_time: activeTrade.trigger_candle_time,
      n,
      offset_mode: offsetMode,
      eval_mode: evalMode,
      target_tf: targetTf,
    },
  };
}

export function efficiencyRatioSignal(
  ctx: SignalEngineContext,
  symbol: string,
  config: any,
  interval: string,
  side?: 'LONG' | 'SHORT',
  purpose: 'entry' | 'exit' = 'entry',
  passedCandles?: Candle[],
  minimal: boolean = false,
  signalType: string = 'efficiency_ratio',
): boolean | SignalDetail {
  const params: any = config.signal_params || {};
  const period = Math.max(2, parseInt(String(ctx.resolveSignalParam(params, signalType, 'efficiency_ratio', 'er_period', 10)), 10) || 10);
  const minThreshold = Number(ctx.resolveSignalParam(params, signalType, 'efficiency_ratio', 'er_min_threshold', 0.35));
  const rawDir = ctx.resolveSignalParam(params, signalType, 'efficiency_ratio', 'er_directional', true);
  const directional = rawDir !== false && rawDir !== 'false';
  const rawMode = String(ctx.resolveSignalParam(params, signalType, 'efficiency_ratio', 'er_mode', 'completed'));
  const mode: EfficiencyRatioMode = rawMode === 'live' ? 'live' : 'completed';

  const candles = passedCandles || ctx.klineStore.getRawCandles(symbol, interval);
  const isBt = Boolean(config._bt_candles_by_interval);
  const res = ctx.getCachedEfficiencyRatio(symbol, interval, candles, {
    period,
    minThreshold,
    directional,
    mode,
  }, isBt);

  if (!res.sufficientData) {
    if (minimal) return false;
    return {
      fired: false,
      status: 'approaching',
      value: 0,
      threshold: res.threshold,
      unit: 'ER',
      metric: 'efficiency_ratio',
      description: `ER(${period}) warming up (${candles.length}/${period + 2} bars on ${interval})`,
      insufficientData: true,
      er: 0,
      period,
      direction: 'NEUTRAL',
      regime: 'CHOP',
      directional,
      mode,
      timeframe: interval,
    };
  }

  let fired = false;
  let dirBlocked = false;
  if (purpose === 'exit') {
    const chopCollapse = res.er < res.threshold;
    const dirFlip = directional && side && res.direction !== 'NEUTRAL' && res.direction !== side;
    fired = Boolean(chopCollapse || dirFlip);
  } else {
    const dirOk = !directional || !side || res.direction === side;
    dirBlocked = Boolean(directional && side && res.direction !== side);
    fired = res.er >= res.threshold && dirOk;
  }

  if (minimal) return fired;

  const status: SignalDetail['status'] = fired
    ? 'fired'
    : dirBlocked
      ? 'blocked'
      : 'approaching';

  return {
    fired,
    status,
    rejected: !fired && dirBlocked,
    value: res.er,
    threshold: res.threshold,
    unit: 'ER',
    metric: 'efficiency_ratio',
    description: purpose === 'exit'
      ? fired
        ? `ER(${period}) exit triggered: ${res.er.toFixed(2)} (${res.regime}, dir ${res.direction})`
        : `ER(${period}) trend intact: ${res.er.toFixed(2)} >= ${res.threshold.toFixed(2)}`
      : fired
        ? `ER(${period}) ${res.er.toFixed(2)} >= ${res.threshold.toFixed(2)} (${res.regime} · ${res.direction})`
        : dirBlocked
          ? `ER(${period}) ${res.er.toFixed(2)} aligned ${res.direction} (opposes ${side})`
          : `ER(${period}) ${res.er.toFixed(2)} < ${res.threshold.toFixed(2)} (${res.regime})`,
    er: res.er,
    direction: res.direction,
    regime: res.regime,
    period,
    directional,
    mode,
    timeframe: interval,
  };
}

export function noiseBandSignal(
  ctx: SignalEngineContext,
  symbol: string,
  config: any,
  interval: string,
  side?: 'LONG' | 'SHORT',
  purpose: 'entry' | 'exit' = 'entry',
  passedCandles?: Candle[],
  minimal: boolean = false,
  signalType: string = 'noise_band',
): boolean | SignalDetail {
  const params: any = config.signal_params || {};
  const rawAnchor = String(ctx.resolveSignalParam(params, signalType, 'noise_band', 'noise_band_anchor', 'day_open'));
  const anchor: NoiseBandAnchor = rawAnchor === 'rolling_open' || rawAnchor === 'prev_close' ? rawAnchor : 'day_open';
  const lookback = Math.max(3, parseInt(String(ctx.resolveSignalParam(params, signalType, 'noise_band', 'noise_band_lookback', 14)), 10) || 14);
  const multiplier = Number(ctx.resolveSignalParam(params, signalType, 'noise_band', 'noise_band_multiplier', 1.0));
  const rawVol = String(ctx.resolveSignalParam(params, signalType, 'noise_band', 'noise_band_vol_method', 'avg_abs_move'));
  const volMethod: NoiseBandVolMethod = rawVol === 'atr' ? 'atr' : 'avg_abs_move';
  const rawMode = String(ctx.resolveSignalParam(params, signalType, 'noise_band', 'noise_band_mode', 'close_break'));
  const mode: NoiseBandMode = rawMode === 'closed_candle_confirm' || rawMode === 'live_break' ? rawMode : 'close_break';
  const maxExpansionPct = Number(ctx.resolveSignalParam(params, signalType, 'noise_band', 'noise_band_max_expansion_pct', 0));

  const candles = passedCandles || ctx.klineStore.getRawCandles(symbol, interval);
  const isBt = Boolean(config._bt_candles_by_interval);
  const res = ctx.getCachedNoiseBand(symbol, interval, candles, {
    anchor,
    lookback,
    multiplier,
    volMethod,
    mode,
    maxExpansionPct,
    purpose,
    positionSide: side,
  }, isBt);

  if (!res.sufficientData) {
    if (minimal) return false;
    return {
      fired: false,
      status: 'approaching',
      value: res.livePrice,
      threshold: 0,
      unit: 'USDT',
      metric: 'noise_band',
      description: `Noise Band(${lookback}) warming up (${candles.length}/${lookback + 2} bars on ${interval})`,
      insufficientData: true,
      threshold_is_price: true,
      timeframe: interval,
    };
  }

  let fired = false;
  if (purpose === 'exit') {
    fired = res.fired;
  } else if (side === 'LONG') {
    fired = res.fired && res.side === 'LONG';
  } else if (side === 'SHORT') {
    fired = res.fired && res.side === 'SHORT';
  } else {
    fired = res.fired;
  }

  if (minimal) return fired;

  const targetBand = purpose === 'exit'
    ? res.anchor
    : side === 'SHORT'
      ? res.lowerBand
      : res.upperBand;
  const isOverCapForSide = res.overCap && (!side || (side === 'LONG' && res.evalPrice > res.upperBand) || (side === 'SHORT' && res.evalPrice < res.lowerBand));
  const status: SignalDetail['status'] = isOverCapForSide
    ? 'blocked'
    : fired
      ? 'fired'
      : 'approaching';

  const sideLabel = side || (res.side ?? 'LONG');
  const desc = purpose === 'exit'
    ? fired
      ? `Noise Band exit: ${ctx.formatAdaptiveNumber(res.evalPrice)} crossed anchor ${ctx.formatAdaptiveNumber(res.anchor)}`
      : `Price ${ctx.formatAdaptiveNumber(res.evalPrice)} holding beyond anchor ${ctx.formatAdaptiveNumber(res.anchor)}`
    : isOverCapForSide
      ? `Noise Band over-cap (${res.expansionPct.toFixed(0)}% > ${res.maxExpansionPct}% cap)`
      : fired
        ? `Noise Band ${sideLabel} breakout: ${ctx.formatAdaptiveNumber(res.evalPrice)} ${sideLabel === 'LONG' ? '>' : '<'} ${ctx.formatAdaptiveNumber(targetBand)} (±${res.bandWidthPct.toFixed(2)}%)`
        : `Inside Noise Band [${ctx.formatAdaptiveNumber(res.lowerBand)} – ${ctx.formatAdaptiveNumber(res.upperBand)}] (±${res.bandWidthPct.toFixed(2)}%)`;

  return {
    fired,
    status,
    rejected: isOverCapForSide,
    value: res.evalPrice,
    threshold: targetBand,
    unit: 'USDT',
    metric: 'noise_band',
    description: desc,
    threshold_is_price: true,
    anchor: res.anchor,
    anchor_type: res.anchorType,
    upper_band: res.upperBand,
    lower_band: res.lowerBand,
    band_width_pct: res.bandWidthPct,
    vol_metric_pct: res.volMetricPct,
    band_position: res.bandPosition,
    dist_to_upper_pct: res.distToUpperPct,
    dist_to_lower_pct: res.distToLowerPct,
    expansion_pct: res.expansionPct,
    max_expansion_pct: res.maxExpansionPct,
    over_cap: isOverCapForSide,
    nb_state: res.state,
    lookback: res.lookback,
    multiplier: res.multiplier,
    vol_method: res.volMethod,
    mode: res.mode,
    timeframe: interval,
  };
}

export function adxSignal(
  ctx: SignalEngineContext,
  symbol: string,
  config: any,
  interval: string,
  side?: 'LONG' | 'SHORT',
  purpose: 'entry' | 'exit' = 'entry',
  passedCandles?: Candle[],
  minimal: boolean = false,
  signalType: string = 'adx',
): boolean | SignalDetail {
  const params: any = config.signal_params || {};
  const period = Math.max(2, parseInt(String(ctx.resolveSignalParam(params, signalType, 'adx', 'adx_period', 14)), 10) || 14);
  const minThreshold = Number(ctx.resolveSignalParam(params, signalType, 'adx', 'adx_min_threshold', 23));
  const rawDir = ctx.resolveSignalParam(params, signalType, 'adx', 'adx_directional', false);
  const directional = rawDir === true || rawDir === 'true';
  const mode: 'completed' | 'live' = String(ctx.resolveSignalParam(params, signalType, 'adx', 'adx_mode', 'completed')) === 'live' ? 'live' : 'completed';
  const candles = passedCandles || ctx.klineStore.getRawCandles(symbol, interval);
  const isBt = Boolean(config._bt_candles_by_interval);

  const res = ctx.getCachedRegimeResult(
    'adx', symbol, interval, candles, `${period}:${minThreshold}:${directional ? 1 : 0}:${mode}`, mode, isBt,
    () => computeADX(candles, { period, minThreshold, directional, mode }),
  );

  if (!res.sufficientData) {
    if (minimal) return false;
    return {
      fired: false, status: 'approaching', value: 0, threshold: res.threshold, unit: 'ADX', metric: 'adx',
      description: `ADX(${period}) warming up (${candles.length}/${period * 2 + 2} bars on ${interval})`,
      insufficientData: true, adx: 0, plus_di: 0, minus_di: 0, period, directional, timeframe: interval,
    };
  }

  let fired = false;
  let dirBlocked = false;
  if (purpose === 'exit') {
    fired = res.adx < res.threshold || Boolean(directional && side && res.direction !== 'NEUTRAL' && res.direction !== side);
  } else {
    const dirOk = !directional || !side || res.direction === side;
    dirBlocked = Boolean(directional && side && res.direction !== side);
    fired = res.adx >= res.threshold && dirOk;
  }
  if (minimal) return fired;

  return {
    fired,
    status: fired ? 'fired' : dirBlocked ? 'blocked' : 'approaching',
    rejected: !fired && dirBlocked,
    value: res.adx,
    threshold: res.threshold,
    unit: 'ADX',
    metric: 'adx',
    adx: res.adx,
    plus_di: res.plusDi,
    minus_di: res.minusDi,
    direction: res.direction,
    regime: res.regime,
    period,
    directional,
    timeframe: interval,
    description: purpose === 'exit'
      ? (fired ? `ADX(${period}) trend weakened: ${res.adx.toFixed(1)} < ${res.threshold}` : `ADX(${period}) ${res.adx.toFixed(1)} >= ${res.threshold}`)
      : fired
        ? `ADX(${period}) ${res.adx.toFixed(1)} >= ${res.threshold} (+DI ${res.plusDi.toFixed(0)} / -DI ${res.minusDi.toFixed(0)})`
        : dirBlocked
          ? `ADX(${period}) ${res.adx.toFixed(1)} DI opposes ${side} (+DI ${res.plusDi.toFixed(0)} / -DI ${res.minusDi.toFixed(0)})`
          : `ADX(${period}) ${res.adx.toFixed(1)} < ${res.threshold} (${res.regime})`,
  };
}

export function choppinessSignal(
  ctx: SignalEngineContext,
  symbol: string,
  config: any,
  interval: string,
  _side?: 'LONG' | 'SHORT',
  purpose: 'entry' | 'exit' = 'entry',
  passedCandles?: Candle[],
  minimal: boolean = false,
  signalType: string = 'choppiness',
): boolean | SignalDetail {
  const params: any = config.signal_params || {};
  const period = Math.max(2, parseInt(String(ctx.resolveSignalParam(params, signalType, 'choppiness', 'chop_period', 14)), 10) || 14);
  const maxThreshold = Number(ctx.resolveSignalParam(params, signalType, 'choppiness', 'chop_max_threshold', 45));
  const mode: 'completed' | 'live' = String(ctx.resolveSignalParam(params, signalType, 'choppiness', 'chop_mode', 'completed')) === 'live' ? 'live' : 'completed';
  const candles = passedCandles || ctx.klineStore.getRawCandles(symbol, interval);
  const isBt = Boolean(config._bt_candles_by_interval);

  const res = ctx.getCachedRegimeResult(
    'chop', symbol, interval, candles, `${period}:${maxThreshold}:${mode}`, mode, isBt,
    () => computeChoppinessIndex(candles, { period, maxThreshold, mode }),
  );

  if (!res.sufficientData) {
    if (minimal) return false;
    return {
      fired: false, status: 'approaching', value: 50, threshold: res.threshold, unit: 'CHOP', metric: 'choppiness',
      description: `Choppiness(${period}) warming up (${candles.length}/${period + 2} bars on ${interval})`,
      insufficientData: true, chop: 50, period, timeframe: interval,
    };
  }

  const fired = purpose === 'exit' ? res.chop > res.threshold : res.chop <= res.threshold;
  if (minimal) return fired;

  return {
    fired,
    status: fired ? 'fired' : res.chop >= 61.8 ? 'blocked' : 'approaching',
    rejected: purpose === 'entry' && res.chop >= 61.8,
    value: res.chop,
    threshold: res.threshold,
    unit: 'CHOP',
    metric: 'choppiness',
    chop: res.chop,
    regime: res.regime,
    period,
    timeframe: interval,
    description: purpose === 'exit'
      ? (fired ? `Choppiness(${period}) entered chop: ${res.chop.toFixed(1)} > ${res.threshold}` : `Choppiness(${period}) trending: ${res.chop.toFixed(1)} <= ${res.threshold}`)
      : fired
        ? `Choppiness(${period}) ${res.chop.toFixed(1)} <= ${res.threshold} (${res.regime})`
        : `Choppiness(${period}) ${res.chop.toFixed(1)} > ${res.threshold} (${res.regime})`,
  };
}

export function emaSlopeSignal(
  ctx: SignalEngineContext,
  symbol: string,
  config: any,
  interval: string,
  side?: 'LONG' | 'SHORT',
  purpose: 'entry' | 'exit' = 'entry',
  passedCandles?: Candle[],
  minimal: boolean = false,
  signalType: string = 'ema_slope',
): boolean | SignalDetail {
  const params: any = config.signal_params || {};
  const period = Math.max(2, parseInt(String(ctx.resolveSignalParam(params, signalType, 'ema_slope', 'ema_slope_period', 50)), 10) || 50);
  const lookback = Math.max(1, parseInt(String(ctx.resolveSignalParam(params, signalType, 'ema_slope_lookback', 'ema_slope_lookback', 3)), 10) || 3);
  const lookbackVal = Math.max(1, parseInt(String(ctx.resolveSignalParam(params, signalType, 'ema_slope', 'ema_slope_lookback', lookback)), 10) || 3);
  const minSlopePct = Number(ctx.resolveSignalParam(params, signalType, 'ema_slope', 'ema_slope_min_pct', 0.05));
  const mode: 'completed' | 'live' = String(ctx.resolveSignalParam(params, signalType, 'ema_slope', 'ema_slope_mode', 'completed')) === 'live' ? 'live' : 'completed';
  const candles = passedCandles || ctx.klineStore.getRawCandles(symbol, interval);
  const isBt = Boolean(config._bt_candles_by_interval);

  const res = ctx.getCachedRegimeResult(
    'ema_slope', symbol, interval, candles, `${period}:${lookbackVal}:${minSlopePct}:${mode}`, mode, isBt,
    () => computeEmaSlope(candles, { period, lookback: lookbackVal, minSlopePct, mode }),
  );

  if (!res.sufficientData) {
    if (minimal) return false;
    return {
      fired: false, status: 'approaching', value: 0, threshold: res.minSlopePct, unit: '%', metric: 'ema_slope',
      description: `EMA(${period}) slope warming up (${candles.length}/${period + lookbackVal + 2} bars on ${interval})`,
      insufficientData: true, slope_pct: 0, ema: 0, period, lookback: lookbackVal, direction: 'FLAT', timeframe: interval,
    };
  }

  let fired = false;
  let dirBlocked = false;
  if (purpose === 'exit') {
    fired = Boolean(side && res.direction !== 'FLAT' && res.direction !== side);
  } else {
    const dirOk = !side ? res.direction !== 'FLAT' : res.direction === side;
    dirBlocked = Boolean(side && res.direction !== 'FLAT' && res.direction !== side);
    fired = dirOk;
  }
  if (minimal) return fired;

  const signStr = res.slopePct >= 0 ? `+${res.slopePct.toFixed(3)}%` : `${res.slopePct.toFixed(3)}%`;
  return {
    fired,
    status: fired ? 'fired' : dirBlocked ? 'blocked' : 'approaching',
    rejected: !fired && dirBlocked,
    value: res.slopePct,
    threshold: res.minSlopePct,
    unit: '%',
    metric: 'ema_slope',
    slope_pct: res.slopePct,
    ema: res.ema,
    prev_ema: res.prevEma,
    direction: res.direction,
    period,
    lookback: lookbackVal,
    timeframe: interval,
    description: fired
      ? `EMA(${period}) slope ${signStr} over ${lookbackVal}b aligned ${res.direction}`
      : dirBlocked
        ? `EMA(${period}) slope ${signStr} (${res.direction}) opposes ${side}`
        : `EMA(${period}) slope ${signStr} below ±${res.minSlopePct}%`,
  };
}

export function atrPercentileSignal(
  ctx: SignalEngineContext,
  symbol: string,
  config: any,
  interval: string,
  _side?: 'LONG' | 'SHORT',
  purpose: 'entry' | 'exit' = 'entry',
  passedCandles?: Candle[],
  minimal: boolean = false,
  signalType: string = 'atr_percentile',
): boolean | SignalDetail {
  const params: any = config.signal_params || {};
  const period = Math.max(2, parseInt(String(ctx.resolveSignalParam(params, signalType, 'atr_percentile', 'atr_pct_period', 14)), 10) || 14);
  const lookback = Math.max(10, parseInt(String(ctx.resolveSignalParam(params, signalType, 'atr_percentile', 'atr_pct_lookback', 100)), 10) || 100);
  const minPct = Number(ctx.resolveSignalParam(params, signalType, 'atr_percentile', 'atr_pct_min', 30));
  const maxPct = Number(ctx.resolveSignalParam(params, signalType, 'atr_percentile', 'atr_pct_max', 90));
  const mode: 'completed' | 'live' = String(ctx.resolveSignalParam(params, signalType, 'atr_percentile', 'atr_pct_mode', 'completed')) === 'live' ? 'live' : 'completed';
  const candles = passedCandles || ctx.klineStore.getRawCandles(symbol, interval);
  const isBt = Boolean(config._bt_candles_by_interval);

  const res = ctx.getCachedRegimeResult(
    'atr_pct', symbol, interval, candles, `${period}:${lookback}:${minPct}:${maxPct}:${mode}`, mode, isBt,
    () => computeAtrPercentile(candles, { period, lookback, minPct, maxPct, mode }),
  );

  if (!res.sufficientData) {
    if (minimal) return false;
    return {
      fired: false, status: 'approaching', value: 50, threshold: minPct, unit: 'pctl', metric: 'atr_percentile',
      description: `ATR Percentile warming up (${candles.length}/${period + Math.min(20, lookback) + 2} bars on ${interval})`,
      insufficientData: true, atr_percentile: 50, atr_pct_min: minPct, atr_pct_max: maxPct, period, lookback, timeframe: interval,
    };
  }

  const fired = purpose === 'exit' ? !res.inBand : res.inBand;
  if (minimal) return fired;

  return {
    fired,
    status: fired ? 'fired' : res.state === 'EXTREME_VOL' ? 'blocked' : 'approaching',
    rejected: purpose === 'entry' && !res.inBand && res.state === 'EXTREME_VOL',
    value: res.percentile,
    threshold: res.minPct,
    unit: 'pctl',
    metric: 'atr_percentile',
    atr_percentile: res.percentile,
    atr_pct_min: res.minPct,
    atr_pct_max: res.maxPct,
    atr: res.atr,
    atr_pct_of_price: res.atrPctOfPrice,
    vol_state: res.state,
    period,
    lookback: res.lookback,
    timeframe: interval,
    description: fired
      ? `ATR(${period}) at ${res.percentile.toFixed(0)}th pctl inside [${res.minPct}–${res.maxPct}] (${res.atrPctOfPrice.toFixed(2)}% px)`
      : `ATR(${period}) at ${res.percentile.toFixed(0)}th pctl (${res.state === 'LOW_VOL' ? 'too quiet' : 'extreme vol'} vs [${res.minPct}–${res.maxPct}])`,
  };
}

export function relativeVolumeSignal(
  ctx: SignalEngineContext,
  symbol: string,
  config: any,
  interval: string,
  _side?: 'LONG' | 'SHORT',
  purpose: 'entry' | 'exit' = 'entry',
  passedCandles?: Candle[],
  minimal: boolean = false,
  signalType: string = 'relative_volume',
): boolean | SignalDetail {
  const params: any = config.signal_params || {};
  const period = Math.max(2, parseInt(String(ctx.resolveSignalParam(params, signalType, 'relative_volume', 'rvol_period', 20)), 10) || 20);
  const minMultiplier = Number(ctx.resolveSignalParam(params, signalType, 'relative_volume', 'rvol_min_multiplier', 1.3));
  const mode: 'completed' | 'live' = String(ctx.resolveSignalParam(params, signalType, 'relative_volume', 'rvol_mode', 'completed')) === 'live' ? 'live' : 'completed';
  const candles = passedCandles || ctx.klineStore.getRawCandles(symbol, interval);
  const isBt = Boolean(config._bt_candles_by_interval);

  const res = ctx.getCachedRegimeResult(
    'rvol', symbol, interval, candles, `${period}:${minMultiplier}:${mode}`, mode, isBt,
    () => computeRelativeVolume(candles, { period, minMultiplier, mode }),
  );

  if (!res.sufficientData) {
    if (minimal) return false;
    return {
      fired: false, status: 'approaching', value: 0, threshold: res.threshold, unit: 'x', metric: 'relative_volume',
      description: `RVOL(${period}) warming up (${candles.length}/${period + 2} bars on ${interval})`,
      insufficientData: true, rvol: 0, period, timeframe: interval,
    };
  }

  const fired = purpose === 'exit' ? res.rvol < res.threshold : res.fired;
  if (minimal) return fired;

  return {
    fired,
    status: fired ? 'fired' : 'approaching',
    value: res.rvol,
    threshold: res.threshold,
    unit: 'x',
    metric: 'relative_volume',
    rvol: res.rvol,
    rvol_state: res.state,
    period,
    timeframe: interval,
    description: fired
      ? `RVOL(${period}) ${res.rvol.toFixed(2)}x >= ${res.threshold.toFixed(2)}x (${res.state})`
      : `RVOL(${period}) ${res.rvol.toFixed(2)}x < ${res.threshold.toFixed(2)}x`,
  };
}

export function momentumPullbackSignal(
  ctx: SignalEngineContext,
  symbol: string,
  config: any,
  interval: string,
  side?: 'LONG' | 'SHORT',
  _purpose: 'entry' | 'exit' = 'entry',
  passedCandles?: Candle[],
  minimal: boolean = false,
  signalType: string = 'momentum_pullback',
): boolean | SignalDetail {
  const params: any = config.signal_params || {};
  const impulseLookback = Math.max(5, parseInt(String(ctx.resolveSignalParam(params, signalType, 'momentum_pullback', 'mp_impulse_lookback', 20)), 10) || 20);
  const emaPeriod = Math.max(5, parseInt(String(ctx.resolveSignalParam(params, signalType, 'momentum_pullback', 'mp_ema_period', 20)), 10) || 20);
  const pullbackMinBars = Math.max(1, parseInt(String(ctx.resolveSignalParam(params, signalType, 'momentum_pullback', 'mp_pullback_min_bars', 2)), 10) || 2);
  const pullbackMaxBars = Math.max(pullbackMinBars, parseInt(String(ctx.resolveSignalParam(params, signalType, 'momentum_pullback', 'mp_pullback_max_bars', 8)), 10) || 8);
  const rawVolC = ctx.resolveSignalParam(params, signalType, 'momentum_pullback', 'mp_require_vol_contraction', true);
  const requireVolContraction = rawVolC !== false && rawVolC !== 'false';
  const rawVolE = ctx.resolveSignalParam(params, signalType, 'momentum_pullback', 'mp_require_trigger_vol_expansion', true);
  const requireTriggerVolExpansion = rawVolE !== false && rawVolE !== 'false';
  const maxEmaAtrDist = Number(ctx.resolveSignalParam(params, signalType, 'momentum_pullback', 'mp_max_ema_atr_dist', 2.0));
  const atrPeriod = Math.max(5, parseInt(String(ctx.resolveSignalParam(params, signalType, 'momentum_pullback', 'mp_atr_period', 14)), 10) || 14);
  const mode: 'completed' | 'live' = String(ctx.resolveSignalParam(params, signalType, 'momentum_pullback', 'mp_mode', 'completed')) === 'live' ? 'live' : 'completed';
  const candles = passedCandles || ctx.klineStore.getRawCandles(symbol, interval);
  const isBt = Boolean(config._bt_candles_by_interval);

  const paramTag = `${impulseLookback}:${emaPeriod}:${pullbackMinBars}:${pullbackMaxBars}:${requireVolContraction ? 1 : 0}:${requireTriggerVolExpansion ? 1 : 0}:${maxEmaAtrDist}:${atrPeriod}:${mode}:${side || 'ANY'}`;
  const res = ctx.getCachedRegimeResult(
    'mp', symbol, interval, candles, paramTag, mode, isBt,
    () => computeMomentumPullback(candles, {
      impulseLookback,
      emaPeriod,
      pullbackMinBars,
      pullbackMaxBars,
      requireVolContraction,
      requireTriggerVolExpansion,
      maxEmaAtrDist,
      atrPeriod,
      mode,
      preferredSide: side,
    }),
  );

  if (!res.sufficientData) {
    if (minimal) return false;
    return {
      fired: false, status: 'approaching', value: 0, threshold: 3, unit: 'stage', metric: 'momentum_pullback',
      description: `Momentum Pullback warming up (${candles.length}/${Math.max(impulseLookback + pullbackMaxBars + 2, emaPeriod + 2)} bars on ${interval})`,
      insufficientData: true, mp_stage: 0, mp_stage_label: 'SCANNING', timeframe: interval,
    };
  }

  const fired = res.fired && (!side || res.side === side);
  if (minimal) return fired;

  const status: SignalDetail['status'] = res.overExtended && res.triggerPassed
    ? 'blocked'
    : fired
      ? 'fired'
      : 'approaching';

  const desc = fired
    ? `Pullback Continuation ${res.side}: Impulse(${impulseLookback}) -> ${res.pullbackBars}b PB -> Trigger (${res.emaDistAtr} ATR from EMA${emaPeriod})`
    : res.overExtended && res.triggerPassed
      ? `Over-extended: ${res.emaDistAtr} ATR > ${maxEmaAtrDist} ATR cap from EMA${emaPeriod}`
      : res.stage === 2
        ? `Stage 2/3 Pullback (${res.pullbackBars}/${pullbackMaxBars}b near EMA${emaPeriod}) — awaiting break of ${ctx.formatAdaptiveNumber(res.triggerLevel)}`
        : res.stage === 1
          ? `Stage 1/3 Impulse detected (${res.impulseBarAgo}b ago) — awaiting pullback to EMA${emaPeriod}`
          : `Scanning for ${impulseLookback}-bar breakout impulse on ${interval}`;

  return {
    fired,
    status,
    rejected: Boolean(res.overExtended && res.triggerPassed),
    value: res.evalClose,
    threshold: res.triggerLevel,
    threshold_is_price: true,
    unit: 'USDT',
    metric: 'momentum_pullback',
    description: desc,
    mp_stage: res.stage,
    mp_stage_label: res.stageLabel,
    impulse_passed: res.impulsePassed,
    impulse_bar_ago: res.impulseBarAgo,
    impulse_level: res.impulseLevel,
    pullback_passed: res.pullbackPassed,
    pullback_bars: res.pullbackBars,
    pullback_min_bars: res.pullbackMinBars,
    pullback_max_bars: res.pullbackMaxBars,
    vol_contracted: res.volContracted,
    trigger_passed: res.triggerPassed,
    trigger_vol_expanded: res.triggerVolExpanded,
    ema: res.ema,
    ema_period: res.emaPeriod,
    atr: res.atr,
    ema_dist_atr: res.emaDistAtr,
    max_ema_atr_dist: res.maxEmaAtrDist,
    over_extended: res.overExtended,
    pattern_low: res.patternLow,
    pattern_high: res.patternHigh,
    impulse_lookback: res.impulseLookback,
    timeframe: interval,
  };
}

export function vwapFilterSignal(
  ctx: SignalEngineContext,
  symbol: string,
  config: SessionConfig,
  interval: string,
  direction?: 'LONG' | 'SHORT',
  purpose: 'entry' | 'exit' = 'entry',
  candlesOverride?: Candle[],
  minimal = false,
  signalType: string = 'vwap_filter',
): SignalDetail | boolean {
  if (!direction) {
    if (minimal) return false;
    return {
      fired: false,
      status: 'blocked',
      rejected: true,
      value: 0,
      threshold: 0,
      threshold_is_price: true,
      unit: 'USDT',
      metric: 'vwap_filter',
      description: 'VWAP filter requires a direction',
    };
  }

  const params: any = config.signal_params || {};
  const anchor = String(ctx.resolveSignalParam(params, signalType, 'vwap_filter', 'vwap_anchor', 'utc_day')) === 'rolling'
    ? 'rolling'
    : 'utc_day';
  const rollingPeriod = Math.max(5, parseInt(String(ctx.resolveSignalParam(params, signalType, 'vwap_filter', 'vwap_rolling_period', 50)), 10) || 50);
  const rawFilterMode = String(ctx.resolveSignalParam(params, signalType, 'vwap_filter', 'vwap_mode', 'trend_side'));
  const filterMode = rawFilterMode === 'band_pullback' || rawFilterMode === 'reclaim' ? rawFilterMode : 'trend_side';
  const maxDistPct = Math.max(0, Number(ctx.resolveSignalParam(params, signalType, 'vwap_filter', 'vwap_max_dist_pct', filterMode === 'band_pullback' ? 1.5 : 0)));
  const mode: 'completed' | 'live' = String(ctx.resolveSignalParam(params, signalType, 'vwap_filter', 'vwap_eval_mode', 'completed')) === 'live' ? 'live' : 'completed';

  const candles = candlesOverride || ctx.klineStore.getRawCandles(symbol, interval);
  const evalDir: 'LONG' | 'SHORT' = purpose === 'exit' ? (direction === 'LONG' ? 'SHORT' : 'LONG') : direction;
  const last = candles.length > 0 ? candles[candles.length - 1] : null;
  const cacheKey = last
    ? `vwap:${symbol}:${interval}:${evalDir}:${anchor}:${rollingPeriod}:${filterMode}:${maxDistPct}:${mode}:${candles.length}:${last.time}:${mode === 'live' ? last.close : ''}`
    : '';
  let res = cacheKey ? ctx.caches.regimeIndicatorCache.get(cacheKey) : undefined;
  if (!res) {
    res = computeVwapFilter(candles, evalDir, { anchor, rollingPeriod, filterMode, maxDistPct, mode });
    if (cacheKey) ctx.caches.regimeIndicatorCache.set(cacheKey, res);
  }

  if (!res.sufficientData) {
    if (minimal) return false;
    return {
      fired: false,
      status: 'approaching',
      value: 0,
      threshold: 0,
      threshold_is_price: true,
      unit: 'USDT',
      metric: 'vwap_filter',
      insufficientData: true,
      description: res.reason,
    };
  }

  const fired = Boolean(res.fired);
  if (minimal) return fired;

  return {
    fired,
    status: fired ? 'fired' : res.rejected ? 'blocked' : 'approaching',
    rejected: Boolean(res.rejected),
    value: res.price,
    threshold: res.vwap,
    threshold_is_price: true,
    unit: 'USDT',
    metric: 'vwap_filter',
    description: res.reason,
    vwap: res.vwap,
    vwap_dist_pct: res.distPct,
    vwap_abs_dist_pct: res.absDistPct,
    vwap_anchor: res.anchor,
    vwap_mode: res.filterMode,
    vwap_max_dist_pct: res.maxDistPct,
    vwap_on_trend_side: res.onTrendSide,
    vwap_reclaimed: res.reclaimed,
    timeframe: interval,
  };
}

export function bnfDeviationSignal(
  ctx: SignalEngineContext,
  symbol: string,
  config: any,
  interval: string,
  side: 'LONG' | 'SHORT' = 'LONG',
  purpose: 'entry' | 'exit' = 'entry',
  candlesOverride?: Candle[],
  minimal = false,
  signalType = 'bnf_deviation',
): SignalDetail | boolean {
  if (purpose === 'exit') {
    return bnfMaExitSignal(ctx, symbol, config, interval, side, purpose, candlesOverride, minimal, signalType);
  }

  const params: any = config.signal_params || {};
  const maPeriod = Math.max(5, parseInt(String(ctx.resolveSignalParam(params, signalType, 'bnf_deviation', 'bnf_ma_period', 25)), 10) || 25);
  const baseThresholdPct = Math.abs(Number(ctx.resolveSignalParam(params, signalType, 'bnf_deviation', 'bnf_deviation_threshold', 20)) || 20);
  const rawRegime = String(ctx.resolveSignalParam(params, signalType, 'bnf_deviation', 'bnf_market_regime', 'bull'));
  const marketRegime: BnfMarketRegime = (['bull', 'neutral', 'bear', 'panic'].includes(rawRegime) ? rawRegime : 'bull') as BnfMarketRegime;
  const rawVolTier = String(ctx.resolveSignalParam(params, signalType, 'bnf_deviation', 'bnf_volatility_tier', 'mega_cap'));
  const volatilityTier: BnfVolatilityTier = (['mega_cap', 'standard', 'high_vol'].includes(rawVolTier) ? rawVolTier : 'mega_cap') as BnfVolatilityTier;
  const useRegimeAdjustments = ctx.resolveSignalParam(params, signalType, 'bnf_deviation', 'bnf_use_regime_adjust', true) !== false;
  const minRvol = Number(ctx.resolveSignalParam(params, signalType, 'bnf_deviation', 'bnf_min_rvol', 1.5)) || 1.5;
  const minLowerWickPct = Number(ctx.resolveSignalParam(params, signalType, 'bnf_deviation', 'bnf_min_wick_pct', 35)) || 35;
  const steadyBodyMaxPct = Number(ctx.resolveSignalParam(params, signalType, 'bnf_deviation', 'bnf_steady_body_max_pct', 35)) || 35;
  const slBufferPct = Number(ctx.resolveSignalParam(params, signalType, 'bnf_deviation', 'bnf_sl_buffer_pct', 0.5));
  const exitTargetDeviationPct = Number(ctx.resolveSignalParam(params, signalType, 'bnf_deviation', 'bnf_exit_target_dev_pct', 0));
  const mode: 'completed' | 'live' = String(ctx.resolveSignalParam(params, signalType, 'bnf_deviation', 'bnf_eval_mode', 'completed')) === 'live' ? 'live' : 'completed';

  const candles = candlesOverride || ctx.klineStore.getRawCandles(symbol, interval);
  const res = computeBnfDeviation(candles, {
    maPeriod,
    baseThresholdPct,
    marketRegime,
    volatilityTier,
    useRegimeAdjustments,
    minRvol,
    minLowerWickPct,
    steadyBodyMaxPct,
    slBufferPct: Number.isFinite(slBufferPct) ? slBufferPct : 0.5,
    exitTargetDeviationPct: Number.isFinite(exitTargetDeviationPct) ? exitTargetDeviationPct : 0,
    mode,
    side,
  });

  if (!res.sufficientData) {
    if (minimal) return false;
    return {
      fired: false,
      status: 'approaching',
      value: 0,
      threshold: res.effectiveThresholdPct,
      unit: '%',
      metric: 'bnf_deviation',
      insufficientData: true,
      description: res.reason,
    };
  }

  if (minimal) return res.fired;

  return {
    fired: res.fired,
    status: res.fired ? 'fired' : res.oversoldPassed ? 'approaching' : 'blocked',
    value: res.deviationPct,
    threshold: res.effectiveThresholdPct,
    unit: '%',
    metric: 'bnf_deviation',
    description: res.reason,
    ma_period: res.maPeriod,
    sma: res.sma,
    deviation_pct: res.deviationPct,
    effective_threshold_pct: res.effectiveThresholdPct,
    oversold_passed: res.oversoldPassed,
    rvol: res.rvol,
    min_rvol: res.minRvol,
    volume_spike_passed: res.volumeSpikePassed,
    lower_wick_pct: res.lowerWickPct,
    wick_passed: res.wickRejectionPassed,
    steady_passed: res.steadyAbsorptionPassed,
    exhaustion_confirmed: res.exhaustionConfirmed,
    stage: res.stage,
    stage_label: res.stageLabel,
    sl_price: res.slPrice,
    sl_distance_pct: res.slDistancePct,
    target_price: res.targetPrice,
    target_upside_pct: res.targetUpsidePct,
    reward_to_risk: res.rewardToRisk,
    timeframe: interval,
  };
}

export function bnfMaExitSignal(
  ctx: SignalEngineContext,
  symbol: string,
  config: any,
  interval: string,
  side: 'LONG' | 'SHORT' = 'LONG',
  _purpose: 'entry' | 'exit' = 'exit',
  candlesOverride?: Candle[],
  minimal = false,
  signalType = 'bnf_ma_exit',
): SignalDetail | boolean {
  const params: any = config.signal_params || {};
  const maPeriod = Math.max(5, parseInt(String(ctx.resolveSignalParam(params, signalType, 'bnf_ma_exit', 'bnf_ma_period', 25)), 10) || 25);
  const targetDevPct = Number(ctx.resolveSignalParam(params, signalType, 'bnf_ma_exit', 'bnf_exit_target_dev_pct', -1.0));
  const earlyStallBandPct = Number(ctx.resolveSignalParam(params, signalType, 'bnf_ma_exit', 'bnf_early_stall_band_pct', 3.5));
  const mode: 'completed' | 'live' = String(ctx.resolveSignalParam(params, signalType, 'bnf_ma_exit', 'bnf_eval_mode', 'completed')) === 'live' ? 'live' : 'completed';

  const candles = candlesOverride || ctx.klineStore.getRawCandles(symbol, interval);
  const res = computeBnfMaExit(candles, side, {
    maPeriod,
    targetDeviationPct: Number.isFinite(targetDevPct) ? targetDevPct : -1.0,
    earlyStallBandPct: Number.isFinite(earlyStallBandPct) ? earlyStallBandPct : 3.5,
    mode,
  });

  if (!res.sufficientData) {
    if (minimal) return false;
    return {
      fired: false,
      status: 'approaching',
      value: 0,
      threshold: targetDevPct,
      unit: '%',
      metric: 'bnf_ma_exit',
      insufficientData: true,
      description: res.reason,
    };
  }

  if (minimal) return res.shouldExit;

  return {
    fired: res.shouldExit,
    status: res.shouldExit ? 'fired' : 'approaching',
    value: res.deviationPct,
    threshold: res.targetDeviationPct,
    unit: '%',
    metric: 'bnf_ma_exit',
    description: res.reason,
    sma: res.sma,
    deviation_pct: res.deviationPct,
    momentum_slope_pct: res.momentumSlopePct,
    momentum_state: res.momentumState,
    exit_action: res.exitAction,
    timeframe: interval,
  };
}

export function maCompressionSignal(
  ctx: SignalEngineContext,
  symbol: string,
  config: any,
  interval: string,
  side: 'LONG' | 'SHORT' = 'LONG',
  purpose: 'entry' | 'exit' = 'entry',
  candlesOverride?: Candle[],
  minimal = false,
  signalType = 'ma_compression',
): SignalDetail | boolean {
  const params: any = config.signal_params || {};
  const rawType = String(ctx.resolveSignalParam(params, signalType, 'ma_compression', 'ma_comp_type', 'ema'));
  const maType: MaCompressionType = rawType === 'sma' ? 'sma' : 'ema';
  const fastPeriod = Math.max(3, parseInt(String(ctx.resolveSignalParam(params, signalType, 'ma_compression', 'ma_comp_fast', 20)), 10) || 20);
  const slowPeriod = Math.max(fastPeriod + 2, parseInt(String(ctx.resolveSignalParam(params, signalType, 'ma_compression', 'ma_comp_slow', 50)), 10) || 50);
  const boxLookback = Math.max(3, parseInt(String(ctx.resolveSignalParam(params, signalType, 'ma_compression', 'ma_comp_box_bars', 10)), 10) || 10);
  const maxSpreadPct = Number(ctx.resolveSignalParam(params, signalType, 'ma_compression', 'ma_comp_max_spread_pct', 2.0));
  const maxSlowSlopePct = Number(ctx.resolveSignalParam(params, signalType, 'ma_compression', 'ma_comp_max_slope_pct', 1.5));
  const maxPriorVolRatio = Number(ctx.resolveSignalParam(params, signalType, 'ma_compression', 'ma_comp_max_prior_vol_ratio', 0.95));
  const minBreakoutRvol = Number(ctx.resolveSignalParam(params, signalType, 'ma_compression', 'ma_comp_min_rvol', 1.4));
  const exitBufferPct = Number(ctx.resolveSignalParam(params, signalType, 'ma_compression', 'ma_comp_exit_buffer_pct', 0.25));
  const slBufferPct = Number(ctx.resolveSignalParam(params, signalType, 'ma_compression', 'ma_comp_sl_buffer_pct', 0.3));
  const mode: 'completed' | 'live' = String(ctx.resolveSignalParam(params, signalType, 'ma_compression', 'ma_comp_eval_mode', 'completed')) === 'live' ? 'live' : 'completed';

  const candles = candlesOverride || ctx.klineStore.getRawCandles(symbol, interval);
  const res = computeMaCompression(candles, side, purpose, {
    maType,
    fastPeriod,
    slowPeriod,
    boxLookback,
    maxSpreadPct: Number.isFinite(maxSpreadPct) ? maxSpreadPct : 2.0,
    maxSlowSlopePct: Number.isFinite(maxSlowSlopePct) ? maxSlowSlopePct : 1.5,
    maxPriorVolRatio: Number.isFinite(maxPriorVolRatio) ? maxPriorVolRatio : 0.95,
    minBreakoutRvol: Number.isFinite(minBreakoutRvol) ? minBreakoutRvol : 1.4,
    exitBufferPct: Number.isFinite(exitBufferPct) ? exitBufferPct : 0.25,
    slBufferPct: Number.isFinite(slBufferPct) ? slBufferPct : 0.3,
    mode,
  });

  if (!res.sufficientData) {
    if (minimal) return false;
    return {
      fired: false,
      status: 'approaching',
      value: 0,
      threshold: maxSpreadPct,
      unit: '%',
      metric: 'ma_compression',
      insufficientData: true,
      description: res.reason,
    };
  }

  if (minimal) return res.fired;

  return {
    fired: res.fired,
    status: res.fired ? 'fired' : res.compressed ? 'approaching' : 'blocked',
    rejected: purpose === 'entry' && !res.compressed,
    value: purpose === 'exit' ? res.price : res.spreadPct,
    threshold: purpose === 'exit' ? res.fastMa : res.maxSpreadPct,
    unit: purpose === 'exit' ? '' : '%',
    metric: 'ma_compression',
    description: res.reason,
    ma_type: res.maType,
    fast_ma: res.fastMa,
    slow_ma: res.slowMa,
    spread_pct: res.spreadPct,
    box_high: res.boxHigh,
    box_low: res.boxLow,
    prior_vol_ratio: res.priorVolRatio,
    rvol: res.rvol,
    stage: res.stage,
    sl_price: res.slPrice,
    sl_distance_pct: res.slDistancePct,
    timeframe: interval,
  };
}


