import { price as fmtPrice, formatDuration } from '../lib/formatters.js';
import { formatStopLossDescriptor, formatTakeProfitDescriptor } from './strategySummary.js';
import { evaluateAntiWhipsawStatus, evaluateStrategyAntiWhipsawLocks } from './antiWhipsaw.js';

export const SIGNAL_LABELS = {
  momentum_pct: 'Momentum',
  breakout_hl: 'Breakout H/L',
  ema_price_cross: 'EMA Cross',
  ema_dual: 'EMA Dual',
  ema_dual_cross: 'Dual EMA Cross',
  ema_close: 'EMA Close',
  ema_dual_close: 'Dual EMA Close',
  ma: 'MA Cross',
  engulfing: 'Engulfing',
  macd_impulse: 'MACD Impulse',
  macd_fade: 'MACD Fade',
  macd_pbc: 'MACD PBC',
  macd_divergence: 'MACD Div / Conv',
  macd_convergence: 'MACD Convergence',
  supertrend: 'Supertrend',
  knife_catch: 'Knife Catch',
  htf_breakout: 'HTF Breakout',
  prev_day_breakout: 'Prev-Day Breakout',
  trigger_candle_exit: 'Trigger Candle Exit',
  entry_candle_boundary: 'Trigger Candle Exit',
  efficiency_ratio: 'Efficiency Ratio',
  er_filter: 'ER Chop Filter',
  noise_band: 'Noise Band',
  momentum_pullback: 'Momentum Pullback',
  adx: 'ADX Trend Strength',
  choppiness: 'Choppiness Index',
  ema_slope: 'EMA Slope',
  atr_percentile: 'ATR Percentile',
  relative_volume: 'Relative Volume',
  vwap_filter: 'VWAP Filter',
  bnf_deviation: 'BNF MA Deviation',
  bnf_ma_exit: 'BNF MA Exit',
  ma_compression: 'MA-Compression Squeeze',
};

export function getBaseSignalType(signalType) {
  if (!signalType) return '';
  if (SIGNAL_LABELS[signalType]) return signalType;
  const lastUnderscore = signalType.lastIndexOf('_');
  if (lastUnderscore > 0) {
    const potentialBase = signalType.substring(0, lastUnderscore);
    if (SIGNAL_LABELS[potentialBase]) return potentialBase;
  }
  return signalType;
}

export function formatSignalLabel(signalType) {
  if (!signalType) return 'Unknown';
  if (SIGNAL_LABELS[signalType]) return SIGNAL_LABELS[signalType];
  const base = getBaseSignalType(signalType);
  if (base !== signalType && SIGNAL_LABELS[base]) {
    const suffix = signalType.substring(base.length + 1);
    return `${SIGNAL_LABELS[base]} #${suffix}`;
  }
  return signalType.replace(/_/g, ' ');
}

export function resolveSignalParamClient(params, signalType, baseSignalType, paramKey, defaultValue) {
  if (!params || typeof params !== 'object') return defaultValue;
  if (signalType === baseSignalType) {
    return params[paramKey] !== undefined ? params[paramKey] : defaultValue;
  }
  const suffix = signalType.substring(baseSignalType.length);
  const suffixedKey = `${paramKey}${suffix}`;
  if (params[suffixedKey] !== undefined) return params[suffixedKey];
  if (paramKey.startsWith(baseSignalType)) {
    const replacedKey = signalType + paramKey.substring(baseSignalType.length);
    if (params[replacedKey] !== undefined) return params[replacedKey];
  }
  return params[paramKey] !== undefined ? params[paramKey] : defaultValue;
}

export function formatSignalValue(val, unit, thresholdIsPrice) {
  if (val === undefined || val === null || Number.isNaN(Number(val))) return '---';
  const num = Number(val);
  if (thresholdIsPrice) return fmtPrice(num);
  const decimals = Math.abs(num) >= 100 ? 2 : Math.abs(num) >= 1 ? 3 : 5;
  return `${num.toFixed(decimals)}${unit || ''}`;
}

export function getSignalParamsSummary(config = {}, sigKey, purpose = 'entry') {
  const params = config.signal_params || {};
  const baseType = getBaseSignalType(sigKey);
  const scanTf = config.scan_interval || '5m';
  const rawTf = config.signal_timeframes?.[sigKey];
  let timeframe = (!rawTf || rawTf === 'default') ? scanTf : rawTf;

  const p = (key, fallback) => resolveSignalParamClient(params, sigKey, baseType, key, fallback);

  const tokens = [];

  if (baseType === 'momentum_pct') {
    tokens.push(`±${config.scan_pct_threshold ?? 2.0}% · ${config.scan_lookback ?? 3}b`);
  } else if (baseType === 'breakout_hl') {
    tokens.push(`${config.scan_lookback ?? 3}b H/L`);
  } else if (baseType === 'ma') {
    tokens.push(`MA(${p('ma_period', 20)})`);
  } else if (['ema', 'ema_cross', 'ema_price_cross', 'ema_close'].includes(baseType)) {
    const fallback = p('ema_period', 12);
    const period = purpose === 'exit'
      ? p('exit_ema_period', fallback)
      : p('entry_ema_period', fallback);
    tokens.push(`EMA(${period})`);
  } else if (['ema_dual', 'ema_dual_cross', 'ema_dual_close'].includes(baseType)) {
    const fast = purpose === 'exit'
      ? p('exit_ema_fast', p('entry_ema_fast', p('ema_fast_period', 9)))
      : p('entry_ema_fast', p('exit_ema_fast', p('ema_fast_period', 9)));
    const slow = purpose === 'exit'
      ? p('exit_ema_slow', p('entry_ema_slow', p('ema_slow_period', 21)))
      : p('entry_ema_slow', p('exit_ema_slow', p('ema_slow_period', 21)));
    tokens.push(`EMA ${fast}/${slow}`);
    const macdFilter = p('ema_dual_macd_filter', p('ema_macd_filter_enabled', false));
    if (macdFilter === true || macdFilter === 'true') {
      const mF = p('macd_fast', 12);
      const mS = p('macd_slow', 26);
      const mSig = p('macd_signal', 9);
      tokens.push(`MACD Filter(${mF}/${mS}/${mSig})`);
    }
    if (purpose !== 'exit') {
      const maxPb = Number(p(`${baseType}_max_pullbacks`, p('macd_max_pullbacks_after_ema_dual', 0))) || 0;
      if (maxPb > 0) {
        const pbMode = p(`${baseType}_pullback_mode`, p('macd_pullback_count_mode', 'zero_trough'));
        tokens.push(pbMode === 'slope_pullback' ? `PB≤${maxPb}` : `Troughs≤${maxPb}`);
      }
    }
  } else if (baseType === 'engulfing') {
    const mode = p('engulfing_mode', config.engulfing_mode || 'range');
    const lookback = p('engulfing_lookback', config.engulfing_lookback || 1);
    const streak = p('engulfing_streak', config.engulfing_streak || 1);
    const seq = p('engulfing_sequential', config.engulfing_sequential !== false);
    const reqOpp = p('engulfing_require_opposite', config.engulfing_require_opposite !== false);
    const timing = p('engulfing_timing', config.engulfing_timing || 'is_opportunity');
    const vol = p('engulfing_volume_confirm', config.engulfing_volume_confirm || false);
    const maxExp = Number(p('engulfing_max_expansion_pct', config.engulfing_max_expansion_pct ?? 0));
    tokens.push(`${mode}`);
    tokens.push(`W${lookback}/S${streak}${seq ? ' Seq' : ''}`);
    if (reqOpp === false || reqOpp === 'false') tokens.push('Any-Dir');
    if (timing === 'after_opportunity') tokens.push('Next-Bar');
    if (vol === true || vol === 'true') tokens.push('Vol↑');
    if (maxExp > 0) tokens.push(`Cap ${maxExp}%`);
  } else if (['macd_impulse', 'macd_fade', 'macd_pbc', 'macd_divergence', 'macd_convergence'].includes(baseType)) {
    const mF = p('macd_fast', config.macd_fast || 12);
    const mS = p('macd_slow', config.macd_slow || 26);
    const mSig = p('macd_signal', config.macd_signal || 9);
    tokens.push(`MACD(${mF}/${mS}/${mSig})`);
    if (baseType === 'macd_impulse') {
      const strict = p('macd_strict_expansion', true);
      tokens.push(strict === true || strict === 'true' ? 'Strict' : 'Soft');
      const secondEngulf = String(p('macd_impulse_second_candle_engulf', 'off') || 'off').toLowerCase();
      const firstOppVal = p('macd_impulse_first_candle_engulf_opposite', false);
      const firstAnyVal = p('macd_impulse_first_candle_engulf_any', false);
      const firstSuffix = (firstAnyVal === true || firstAnyVal === 'true')
        ? ' (+1st Any)'
        : (firstOppVal === true || firstOppVal === 'true')
          ? ' (+1st Opp)'
          : '';
      if (secondEngulf === 'body') tokens.push(`2nd Engulf: Body${firstSuffix}`);
      else if (secondEngulf === 'range') tokens.push(`2nd Engulf: Range${firstSuffix}`);
      else if (secondEngulf === 'close_range') tokens.push(`2nd Engulf: Close>H/L${firstSuffix}`);
    }
    if (baseType === 'macd_pbc') {
      const ema = p('macd_pbc_trend_ema', config.macd_pbc_trend_ema || 50);
      const lb = p('macd_pbc_lookback', config.macd_pbc_lookback || 10);
      const mc = p('macd_pbc_max_continuation', config.macd_pbc_max_continuation || 2);
      tokens.push(`EMA(${ema}) · LB:${lb} · Cont:${mc}`);
    }
    if (baseType === 'macd_divergence' || baseType === 'macd_convergence') {
      const mode = p('macd_div_mode', baseType === 'macd_convergence' ? 'convergence' : (config.macd_div_mode || 'all'));
      const minScore = p('macd_div_min_score', config.macd_div_min_score ?? 65);
      const piv = p('macd_div_pivot_window', config.macd_div_pivot_window ?? 3);
      tokens.push(`${String(mode).toUpperCase()} · ≥${minScore}pts · W${piv}`);
    }
    if (purpose !== 'exit' && baseType !== 'macd_fade') {
      const maxPb = Number(p(`${baseType}_max_pullbacks`, p('macd_max_pullbacks_after_ema_dual', 0))) || 0;
      if (maxPb > 0) {
        const defaultMode = baseType === 'macd_pbc' ? 'slope_pullback' : 'zero_trough';
        const pbMode = p(`${baseType}_pullback_mode`, p('macd_pullback_count_mode', defaultMode));
        tokens.push(pbMode === 'slope_pullback' ? `PB≤${maxPb}` : `Troughs≤${maxPb}`);
      }
    }
  } else if (baseType === 'supertrend') {
    const period = p('supertrend_period', 10);
    const mult = p('supertrend_multiplier', 3);
    const mode = p('supertrend_mode', 'trend');
    tokens.push(`ATR(${period})×${mult}`);
    tokens.push(mode === 'crossover' ? 'Crossover' : 'Trend');
  } else if (baseType === 'knife_catch') {
    const roc = p('knife_roc_threshold', 2.0);
    const wick = p('knife_wick_pct', 30.0);
    const lb = p('knife_lookback', 3);
    tokens.push(`ROC≥${roc}% · Wick≥${wick}% · ${lb}b`);
  } else if (baseType === 'efficiency_ratio' || baseType === 'er_filter') {
    const isFilter = baseType === 'er_filter';
    const period = isFilter ? (config.er_filter_period ?? 10) : p('er_period', 10);
    const thr = isFilter ? (config.er_filter_min_threshold ?? 0.30) : p('er_min_threshold', 0.35);
    const dir = isFilter ? Boolean(config.er_filter_directional) : (p('er_directional', true) !== false && p('er_directional', true) !== 'false');
    if (isFilter && config.er_hysteresis_enabled) {
      const offThr = Number(config.er_hysteresis_disable_threshold ?? 0.25);
      tokens.push(`ER(${period}) on ≥${Number(thr).toFixed(2)} / off ≤${offThr.toFixed(2)}`);
    } else {
      tokens.push(`ER(${period}) ≥${Number(thr).toFixed(2)}`);
    }
    if (dir) tokens.push('Dir');
  } else if (baseType === 'noise_band') {
    const lb = p('noise_band_lookback', 14);
    const mult = p('noise_band_multiplier', 1.0);
    const anchor = p('noise_band_anchor', 'day_open');
    const maxExp = Number(p('noise_band_max_expansion_pct', 0)) || 0;
    const anchorLbl = anchor === 'rolling_open' ? 'RollOpen' : anchor === 'prev_close' ? 'PrevClose' : 'DayOpen';
    tokens.push(`NB(${lb})×${mult} · ${anchorLbl}`);
    if (maxExp > 0) tokens.push(`Cap ${maxExp}%`);
  } else if (baseType === 'momentum_pullback') {
    const imp = p('mp_impulse_lookback', 20);
    const emaP = p('mp_ema_period', 20);
    const minB = p('mp_pullback_min_bars', 2);
    const maxB = p('mp_pullback_max_bars', 8);
    const capAtr = p('mp_max_ema_atr_dist', 2.0);
    tokens.push(`Imp(${imp}) → PB(${minB}–${maxB}b) → EMA(${emaP}) · ≤${capAtr} ATR`);
  } else if (baseType === 'bnf_deviation') {
    const ma = p('bnf_ma_period', 25);
    const thr = p('bnf_deviation_threshold', 20);
    const rvol = p('bnf_min_rvol', 1.5);
    const wick = p('bnf_min_wick_pct', 35);
    tokens.push(`MA(${ma}) ≤ -${thr}% · RVOL≥${rvol}x · Wick≥${wick}%`);
  } else if (baseType === 'bnf_ma_exit') {
    const ma = p('bnf_ma_period', 25);
    const target = p('bnf_exit_target_dev_pct', -1.0);
    tokens.push(`MA(${ma}) ≥ ${target}%`);
  } else if (baseType === 'ma_compression') {
    const type = String(p('ma_comp_type', 'ema')).toUpperCase();
    const fast = p('ma_comp_fast', 20);
    const slow = p('ma_comp_slow', 50);
    const spread = p('ma_comp_max_spread_pct', 2.0);
    const rvol = p('ma_comp_min_rvol', 1.4);
    tokens.push(`${type}(${fast}/${slow}) ≤${spread}% · RVOL≥${rvol}x`);
  } else if (baseType === 'adx') {
    const per = p('adx_period', 14);
    const thr = p('adx_min_threshold', 23);
    const dir = p('adx_directional', false);
    tokens.push(`ADX(${per}) ≥${thr}${dir === true || dir === 'true' ? ' · ±DI' : ''}`);
  } else if (baseType === 'choppiness') {
    const per = p('chop_period', 14);
    const maxT = p('chop_max_threshold', 45);
    tokens.push(`CHOP(${per}) ≤${maxT}`);
  } else if (baseType === 'ema_slope') {
    const per = p('ema_slope_period', 50);
    const lb = p('ema_slope_lookback', 3);
    const minP = p('ema_slope_min_pct', 0.05);
    tokens.push(`EMA(${per}) ${lb}b slope ≥${minP}%`);
  } else if (baseType === 'atr_percentile') {
    const per = p('atr_pct_period', 14);
    const lb = p('atr_pct_lookback', 100);
    const lo = p('atr_pct_min', 30);
    const hi = p('atr_pct_max', 90);
    tokens.push(`ATR(${per})/${lb}b [${lo}–${hi}%]`);
  } else if (baseType === 'relative_volume') {
    const per = p('rvol_period', 20);
    const mult = p('rvol_min_multiplier', 1.3);
    tokens.push(`RVOL(${per}) ≥${mult}×`);
  } else if (baseType === 'vwap_filter') {
    const anchor = p('vwap_anchor', 'utc_day') === 'rolling' ? `Roll(${p('vwap_rolling_period', 50)})` : 'UTC Day';
    const mode = p('vwap_mode', 'trend_side');
    const modeLbl = mode === 'band_pullback' ? 'Pullback' : mode === 'reclaim' ? 'Reclaim' : 'Trend Side';
    const cap = Number(p('vwap_max_dist_pct', mode === 'band_pullback' ? 1.5 : 0));
    tokens.push(`VWAP ${anchor} · ${modeLbl}${cap > 0 ? ` ≤${cap}%` : ''}`);
  } else if (baseType === 'htf_breakout' || baseType === 'prev_day_breakout') {
    const refTf = p('htf_breakout_ref_timeframe', config.htf_breakout_ref_timeframe || '1d');
    const trigRaw = p('htf_breakout_trigger_timeframe', config.htf_breakout_trigger_timeframe || '1h');
    const trigTf = (!trigRaw || trigRaw === 'default') ? scanTf : trigRaw;
    timeframe = `${refTf}→${trigTf}`;
    const mode = p('htf_breakout_mode', config.htf_breakout_mode || 'close_break');
    const refLvl = p('htf_breakout_reference_level', config.htf_breakout_reference_level || 'high_low');
    const lb = p('htf_breakout_lookback', config.htf_breakout_lookback ?? 1);
    const buf = Number(p('htf_breakout_buffer_pct', config.htf_breakout_buffer_pct ?? 0));
    const maxExp = Number(p('htf_breakout_max_expansion_pct', config.htf_breakout_max_expansion_pct ?? 0));
    const refLabel = refLvl === 'open_close_body' ? 'Body' : refLvl === 'close_only' ? 'Close' : 'H/L';
    tokens.push(`${mode} · ${refLabel}(${lb})`);
    if (buf > 0) tokens.push(`Buf +${buf}%`);
    if (maxExp > 0) tokens.push(`MaxExp≤${maxExp}%Ref`);
  } else if (baseType === 'trigger_candle_exit' || baseType === 'entry_candle_boundary') {
    const trigRaw = p('trigger_candle_exit_timeframe', config.trigger_candle_exit_timeframe || 'default');
    if (trigRaw && trigRaw !== 'default') timeframe = trigRaw;
    const n = p('trigger_candle_exit_n', config.trigger_candle_exit_n ?? 0);
    const offset = p('trigger_candle_exit_offset_mode', config.trigger_candle_exit_offset_mode || 'prev_and_next');
    const mode = p('trigger_candle_exit_mode', config.trigger_candle_exit_mode || 'close');
    const buf = Number(p('trigger_candle_exit_buffer_pct', config.trigger_candle_exit_buffer_pct ?? 0));
    tokens.push(`${mode} · ±${n} (${offset})`);
    if (buf > 0) tokens.push(`Buf +${buf}%`);
  }

  if (purpose === 'exit') {
    const delayVal = config.exit_signal_delays?.[sigKey];
    if (delayVal !== undefined && Number(delayVal) > 0) {
      tokens.push(`Delay ${delayVal}`);
    }
    const action = config.exit_signal_actions?.[sigKey];
    if (action === 'lock_sl') {
      tokens.push('Action:Lock SL');
    } else if (action === 'close') {
      tokens.push('Action:Close');
    }
  }

  return {
    timeframe,
    paramsText: tokens.join(' · ') || 'Standard',
  };
}

export function getStrategyRulesDiagnostics({
  strategyConfig = {},
  focusedOpp = {},
  activeTrade = null,
  activeTradeCount = 0,
  totalRiskPct = 0,
  startingBal = 10000,
  effectiveGate = 'ACTIVE',
  effectiveReason = 'OK',
  isStrategyPaused = false,
  closedTrades = [],
  nowMs = Date.now(),
} = {}) {
  const scanTf = strategyConfig.scan_interval || '5m';
  const scanThreshold = Number(strategyConfig.scan_pct_threshold ?? 2.0);
  const scanLookback = Number(strategyConfig.scan_lookback ?? 3);
  const entrySide = (strategyConfig.entry_side || 'both').toLowerCase();
  const hasCandidate = focusedOpp && focusedOpp.symbol && focusedOpp.symbol !== '---';
  const candDir = (focusedOpp?.dir || (focusedOpp?.pct >= 0 ? 'long' : 'short')).toUpperCase();
  const sigRes = focusedOpp?.signalResult || {};
  const sigMap = sigRes.signals || {};

  // 1. Entry Rules
  const entryRules = [];

  // Direction Filter
  const sideAllowed = !hasCandidate || entrySide === 'both' || entrySide.toUpperCase() === candDir;
  entryRules.push({
    key: '_entry_side',
    label: 'Entry Side Filter',
    role: 'Gate',
    timeframe: 'All',
    paramsText: entrySide === 'both' ? 'LONG & SHORT allowed' : `${entrySide.toUpperCase()} only`,
    liveText: hasCandidate ? `Candidate: ${candDir}` : 'No candidate',
    thresholdText: entrySide.toUpperCase(),
    status: !hasCandidate ? 'waiting' : (sideAllowed ? 'allowed' : 'rejected'),
    reasonText: !hasCandidate
      ? 'Awaiting directional candidate'
      : (sideAllowed ? `${candDir} permitted by entry_side=${entrySide}` : `${candDir} rejected (entry_side=${entrySide} only)`),
  });

  // Velocity Move
  const oppPct = Math.abs(Number(focusedOpp?.pct || 0));
  const scanPassed = hasCandidate && oppPct >= scanThreshold;
  entryRules.push({
    key: '_velocity',
    label: 'Scan Velocity',
    role: 'Required',
    timeframe: scanTf,
    paramsText: `Min ±${scanThreshold}% over ${scanLookback} bars`,
    liveText: hasCandidate ? `${Number(focusedOpp.pct || 0) >= 0 ? '+' : ''}${Number(focusedOpp.pct || 0).toFixed(2)}%` : '---',
    thresholdText: `±${scanThreshold.toFixed(2)}%`,
    status: !hasCandidate ? 'waiting' : (scanPassed ? 'allowed' : 'waiting'),
    reasonText: !hasCandidate
      ? 'No pair currently above discovery filter'
      : (scanPassed ? `Velocity ${oppPct.toFixed(2)}% >= ${scanThreshold}% threshold` : `Velocity ${oppPct.toFixed(2)}% below ${scanThreshold}% threshold`),
  });

  // Configured Entry Signals
  const enabledSignals = strategyConfig.enabled_signals || [];
  const requiredSignals = strategyConfig.required_signals || [];
  const signalLogic = strategyConfig.signal_logic || 'all';

  for (const sigKey of enabledSignals) {
    const isReq = signalLogic === 'all' || (signalLogic === 'combo' && requiredSignals.includes(sigKey));
    const role = signalLogic === 'any' ? 'Optional' : (isReq ? 'Required' : 'Optional');
    const summary = getSignalParamsSummary(strategyConfig, sigKey, 'entry');
    const detail = sigMap[sigKey];

    let status = 'waiting';
    let liveText = '---';
    let thresholdText = '---';
    let reasonText = hasCandidate ? 'Awaiting candle evaluation' : 'Configured entry condition';

    if (detail) {
      liveText = detail.insufficientData ? 'Warming' : formatSignalValue(detail.value, detail.unit, detail.threshold_is_price);
      thresholdText = detail.threshold !== undefined && detail.threshold !== null
        ? formatSignalValue(detail.threshold, detail.unit, detail.threshold_is_price)
        : (detail.mode || 'Rule Match');

      const baseType = getBaseSignalType(sigKey);
      const isCrossSignal = baseType === 'ema_dual_cross' || baseType === 'ema_cross' || baseType === 'ema_price_cross';
      const candDir = String(focusedOpp?.dir || focusedOpp?.direction || (Number(focusedOpp?.pct || 0) >= 0 ? 'LONG' : 'SHORT')).toUpperCase();
      const vNum = Number(detail.value);
      const tNum = Number(detail.threshold);
      const isCrossAlreadyPassed = Boolean(
        !detail.insufficientData &&
        !detail.fired &&
        !(detail.rejected || detail.status === 'blocked') &&
        (detail.status === 'stale' || (isCrossSignal && Number.isFinite(vNum) && Number.isFinite(tNum) && (candDir === 'SHORT' ? vNum < tNum : vNum > tNum)))
      );

      if (detail.insufficientData) {
        status = 'warming';
        reasonText = detail.description || `Insufficient candles (${detail.value ?? '?'}/${detail.threshold ?? '?'})`;
      } else if (detail.rejected || detail.status === 'blocked') {
        status = 'rejected';
        reasonText = detail.description || 'Condition crossed but rejected by filter/cap';
      } else if (detail.fired && detail.active !== false) {
        status = 'allowed';
        reasonText = detail.description || 'Signal condition satisfied';
      } else if (isCrossAlreadyPassed) {
        status = 'warning';
        reasonText = (detail.description && detail.description.toLowerCase().includes('already crossed'))
          ? detail.description
          : 'Already crossed on prior bar — doesn\'t pass until cross resets';
      } else {
        status = 'waiting';
        reasonText = detail.description || 'Condition not yet crossed';
      }
    }

    entryRules.push({
      key: sigKey,
      label: formatSignalLabel(sigKey),
      role,
      timeframe: summary.timeframe,
      paramsText: summary.paramsText,
      liveText,
      thresholdText,
      status,
      reasonText,
      freshnessTs: detail?.evaluated_at_ms || focusedOpp?.snapshotCapturedAt,
    });
  }

  // Strategy-wide Kaufman Efficiency Ratio (ER) Chop Filter gate
  if ((strategyConfig.er_filter_enabled || sigMap.er_filter) && !enabledSignals.includes('er_filter')) {
    const erSummary = getSignalParamsSummary(strategyConfig, 'er_filter', 'entry');
    const erDetail = sigMap.er_filter;
    const thrVal = Number(erDetail?.threshold ?? strategyConfig.er_filter_min_threshold ?? 0.30);
    let erStatus = 'waiting';
    let erLiveText = '---';
    const erThresholdText = `${thrVal.toFixed(2)}ER`;
    let erReasonText = hasCandidate ? 'Awaiting candle evaluation' : 'Blocks entries when market is choppy';

    if (erDetail) {
      erLiveText = erDetail.insufficientData ? 'Warming' : `${Number(erDetail.er ?? erDetail.value ?? 0).toFixed(2)}ER`;
      if (erDetail.insufficientData) {
        erStatus = 'warming';
        erReasonText = erDetail.description || 'ER chop filter warming up';
      } else if (erDetail.rejected || erDetail.status === 'blocked' || erDetail.fired === false) {
        erStatus = 'rejected';
        erReasonText = erDetail.description || `Blocked: ER ${Number(erDetail.er ?? erDetail.value ?? 0).toFixed(2)} < ${thrVal.toFixed(2)}`;
      } else {
        erStatus = 'allowed';
        erReasonText = erDetail.description || `Trend efficiency passed (${Number(erDetail.er ?? erDetail.value ?? 0).toFixed(2)} >= ${thrVal.toFixed(2)})`;
      }
    }

    entryRules.push({
      key: 'er_filter',
      label: formatSignalLabel('er_filter'),
      role: 'Gate',
      timeframe: erSummary.timeframe,
      paramsText: erSummary.paramsText,
      liveText: erLiveText,
      thresholdText: erThresholdText,
      status: erStatus,
      reasonText: erReasonText,
      freshnessTs: erDetail?.evaluated_at_ms || focusedOpp?.snapshotCapturedAt,
    });
  }

  // Optional Phase 3 Weighted 100-Point Signal Score Gate
  if (strategyConfig.signal_scoring_enabled) {
    const minScore = Number(strategyConfig.signal_min_entry_score ?? 75);
    const ws = focusedOpp?.weighted_score || focusedOpp?.candidate_rank?.weighted_score || null;
    const wsStatus = !hasCandidate || !ws ? 'waiting' : (ws.passed ? 'allowed' : 'rejected');
    entryRules.push({
      key: '_weighted_score',
      label: 'Weighted Signal Score',
      role: 'Gate',
      timeframe: scanTf,
      paramsText: `100-pt composite · Min ${minScore}/100`,
      liveText: ws ? `${ws.total}/100` : '---',
      thresholdText: `≥${minScore}`,
      status: wsStatus,
      reasonText: !ws
        ? `Ranks qualifying setups across HTF, Regime, Pullback, Volume, Momentum & Liquidity`
        : ws.passed
          ? `Score ${ws.total}/100 passed ≥${minScore} quality threshold`
          : `Blocked: Score ${ws.total}/100 below ${minScore}/100 minimum`,
    });
  }

  // 2. Exit Rules & Take Profit
  const exitRules = [];
  const rawExits = [...(strategyConfig.exit_signals || [])];
  if (strategyConfig.trigger_candle_exit_enabled && !rawExits.includes('trigger_candle_exit')) {
    rawExits.push('trigger_candle_exit');
  }
  const exitLogic = strategyConfig.exit_signal_logic || 'any';
  const reqExits = strategyConfig.required_exit_signals || [];
  const activeExitMap = activeTrade?.exit_signals_status || {};

  for (const sigKey of rawExits) {
    const isReq = exitLogic === 'all' || (exitLogic === 'combo' && reqExits.includes(sigKey));
    const role = exitLogic === 'any' ? 'Trigger' : (isReq ? 'Required' : 'Optional');
    const summary = getSignalParamsSummary(strategyConfig, sigKey, 'exit');
    const liveSig = activeExitMap[sigKey];

    let status = 'configured';
    let liveText = activeTrade ? 'Watching' : 'Standby';
    let thresholdText = '---';
    let reasonText = strategyConfig.exit_signals_override_ratchet
      ? 'Overrides trailing ratchet when fired'
      : 'Evaluated on open position';

    if (liveSig) {
      liveText = liveSig.insufficientData ? 'Warming' : formatSignalValue(liveSig.value, liveSig.unit, liveSig.threshold_is_price);
      thresholdText = liveSig.threshold !== undefined && liveSig.threshold !== null
        ? formatSignalValue(liveSig.threshold, liveSig.unit, liveSig.threshold_is_price)
        : 'Signal';

      const baseExitType = getBaseSignalType(sigKey);
      const isCrossExit = baseExitType === 'ema_dual_cross' || baseExitType === 'ema_cross' || baseExitType === 'ema_price_cross';
      const tradeDir = String(activeTrade?.direction || 'LONG').toUpperCase();
      const evNum = Number(liveSig.value);
      const etNum = Number(liveSig.threshold);
      const isExitAlreadyCrossed = Boolean(
        !liveSig.insufficientData &&
        !liveSig.fired &&
        !(liveSig.rejected || liveSig.status === 'blocked') &&
        (liveSig.status === 'stale' || (isCrossExit && Number.isFinite(evNum) && Number.isFinite(etNum) && (tradeDir === 'SHORT' ? evNum > etNum : evNum < etNum)))
      );

      if (liveSig.fired && liveSig.active !== false) {
        status = 'allowed';
        reasonText = liveSig.description || 'Exit signal triggered';
      } else if (liveSig.rejected || liveSig.status === 'blocked') {
        status = 'rejected';
        reasonText = liveSig.description || 'Exit blocked by filter';
      } else if (isExitAlreadyCrossed) {
        status = 'warning';
        reasonText = (liveSig.description && liveSig.description.toLowerCase().includes('already crossed'))
          ? liveSig.description
          : 'Already crossed on prior bar — doesn\'t pass until cross resets';
      } else if (Number(liveSig.remaining_delay) > 0) {
        status = 'warning';
        reasonText = `Delay timer active (${liveSig.remaining_delay}s remaining)`;
      } else {
        status = 'waiting';
        reasonText = liveSig.description || 'Monitoring open trade';
      }
    }

    exitRules.push({
      key: sigKey,
      label: formatSignalLabel(sigKey),
      role,
      timeframe: summary.timeframe,
      paramsText: summary.paramsText,
      liveText,
      thresholdText,
      status,
      reasonText,
    });
  }

  // TP / Guard Ladder Rule
  const tpMode = strategyConfig.tp_mode || 'fixed';
  const tpRatio = Number(strategyConfig.tp_ratio ?? strategyConfig.exit_rr_target ?? 2.0);
  const liveSeq = strategyConfig.live_rr_sequence || [1.0, 2.0, 4.0];
  const exitSeq = strategyConfig.exit_rr_sequence || [0.0, 1.0, 2.0];
  const ladderText = liveSeq.map((t, idx) => `${t}R→${exitSeq[idx] ?? 0}R`).join(', ');
  const tpDesc = formatTakeProfitDescriptor(strategyConfig);

  exitRules.push({
    key: '_tp_ladder',
    label: tpMode === 'fixed' ? 'Fixed Take Profit' : tpMode === 'exp_rr_seq_switch' ? 'Dynamic R:R Ladder' : 'Guard R:R Ladder',
    role: 'Target',
    timeframe: 'Live',
    paramsText: tpDesc.fullText,
    liveText: activeTrade ? `${Number(activeTrade.rr || 0).toFixed(2)}R (Peak ${Number(activeTrade.max_rr ?? activeTrade.max_rr_achieved ?? 0).toFixed(2)}R)` : tpDesc.valueText,
    thresholdText: tpMode === 'fixed' ? `${tpRatio}R` : `${liveSeq[0] ?? 1}R+`,
    status: activeTrade ? 'waiting' : 'configured',
    reasonText: tpMode === 'fixed'
      ? `Static TP placed at ${tpRatio}R${strategyConfig.trailing_stop_enabled ? ' + dynamic trailing' : ''}`
      : 'SL ratchets automatically at each R milestone',
  });

  // Optional MFE-Conditional Time Stop Exit Rule
  if (strategyConfig.time_stop_enabled) {
    const tsCandles = Number(strategyConfig.time_stop_candles ?? 12);
    const tsMinR = Number(strategyConfig.time_stop_min_mfe_r ?? 0.5);
    const tsProg = activeTrade?.time_stop_progress || null;
    const tsPeak = tsProg ? tsProg.peakR : Number(activeTrade?.max_rr ?? activeTrade?.max_rr_achieved ?? 0);
    const tsSafe = activeTrade ? tsPeak >= tsMinR : false;
    exitRules.push({
      key: '_time_stop_mfe',
      label: 'MFE Time Stop',
      role: 'Guard',
      timeframe: scanTf,
      paramsText: `Exit at ${tsCandles}b if peak MFE < ${tsMinR}R`,
      liveText: activeTrade
        ? (tsProg ? `${tsProg.elapsedCandles}/${tsCandles}b · ${tsPeak.toFixed(2)}R` : `Peak ${tsPeak.toFixed(2)}R`)
        : `${tsCandles}b / <${tsMinR}R`,
      thresholdText: `≥${tsMinR}R`,
      status: !activeTrade ? 'configured' : tsSafe ? 'allowed' : 'waiting',
      reasonText: !activeTrade
        ? `Closes stagnant trades after ${tsCandles} ${scanTf} candles if MFE stays below ${tsMinR}R`
        : tsSafe
          ? `Disarmed — trade reached ${tsPeak.toFixed(2)}R (≥${tsMinR}R)`
          : `Monitoring stagnation (${tsProg ? `${tsProg.remainingCandles}b left` : `limit ${tsCandles}b`})`,
    });
  }

  // 3. Risk, SL & Gating Checks
  const riskChecks = [];

  // SL Mode & Bounds
  const slType = strategyConfig.sl_type || 'pct';
  const slMinPct = Number(strategyConfig.sl_min_pct ?? 0.3);
  const slMaxPct = Number(strategyConfig.sl_max_pct ?? 3.0);
  const slOobAction = strategyConfig.sl_out_of_bounds_action || (strategyConfig.reject_entry_if_sl_exceeds_max === false ? 'clamp' : 'reject');
  const slDesc = formatStopLossDescriptor(strategyConfig);
  const slConfigDesc = slDesc.fullText;

  const entryRefSl = activeTrade ? Number(activeTrade.initial_sl ?? activeTrade.sl_price ?? activeTrade.current_sl ?? 0) : 0;
  const rawCandSlDist = hasCandidate && focusedOpp.sl_dist_pct !== undefined && focusedOpp.sl_dist_pct !== null
    ? Number(focusedOpp.sl_dist_pct)
    : (activeTrade && Number(activeTrade.entry_price) > 0 && entryRefSl > 0)
      ? (Math.abs(Number(activeTrade.entry_price) - entryRefSl) / Number(activeTrade.entry_price)) * 100
      : null;
  const candSlDist = (rawCandSlDist !== null && Number.isFinite(rawCandSlDist)) ? rawCandSlDist : null;

  let slStatus = 'allowed';
  let slReason = slType === 'pct'
    ? `Fixed SL placed at ${Number(strategyConfig.sl_distance_pct ?? 0.8)}%`
    : slType === 'atr_swing'
      ? `ATR(${strategyConfig.sl_atr_period ?? 14}) Pullback Swing +${strategyConfig.sl_atr_buffer_mult ?? 0.2}× ATR [${strategyConfig.sl_min_atr ?? 1.2}–${strategyConfig.sl_max_atr ?? 2.5} ATR] · ${slOobAction.toUpperCase()}`
      : `Out-of-bounds action: ${slOobAction.toUpperCase()}`;
  if (candSlDist !== null) {
    const slTag = activeTrade && Number(activeTrade.initial_sl) > 0 ? 'Initial SL' : 'Prospective SL';
    if (slType === 'pct' || slType === 'trailing') {
      // These use a percentage initial distance, not structural lookback bounds.
      slReason = `${slTag} ${candSlDist.toFixed(2)}% · fixed percentage stop (structural bounds not applied)`;
    } else if (candSlDist > slMaxPct) {
      slStatus = slOobAction === 'reject' ? 'rejected' : 'clamped';
      slReason = slOobAction === 'reject'
        ? `${slTag} ${candSlDist.toFixed(2)}% > Max ${slMaxPct}% (Entry Rejected)`
        : `${slTag} ${candSlDist.toFixed(2)}% clamped to Max ${slMaxPct}%`;
    } else if (candSlDist < slMinPct) {
      slStatus = 'clamped';
      slReason = `${slTag} ${candSlDist.toFixed(2)}% < Min ${slMinPct}% (Widened to ${slMinPct}%)`;
    } else {
      slReason = `${slTag} ${candSlDist.toFixed(2)}% within [${slMinPct}% – ${slMaxPct}%]`;
    }
  }

  riskChecks.push({
    key: 'sl_bounds',
    label: `Stop-Loss (${slDesc.shortLabel})`,
    configuredText: slConfigDesc,
    liveText: candSlDist !== null ? `${candSlDist.toFixed(2)}%` : slDesc.valueText,
    status: slStatus,
    reasonText: slReason,
  });

  // Trailing & Risk Release
  const trailingOn = strategyConfig.trailing_stop_enabled === true || slType === 'trailing';
  const trailDesc = trailingOn
    ? `${strategyConfig.trailing_stop_type === 'rr' ? `${strategyConfig.trailing_stop_rr ?? 1.0}R` : `${strategyConfig.trailing_stop_distance_pct ?? 1.0}%`} · Act≥${strategyConfig.trailing_activation_rr ?? 0}R (${strategyConfig.trailing_execution_mode || 'exchange'})`
    : 'Disabled (Ratchet ladder only)';
  riskChecks.push({
    key: 'trailing',
    label: 'Trailing & Protection',
    configuredText: trailDesc,
    liveText: trailingOn ? `Buf ${strategyConfig.trailing_guard_buffer_pct ?? 0.1}%` : 'Ladder Only',
    status: 'neutral',
    reasonText: [
      strategyConfig.force_risk_release ? 'Force risk release ON' : null,
      strategyConfig.release_risk_on_est_pnl_be
        ? (strategyConfig.release_risk_est_pnl_mode === 'rr'
            ? `Est PnL release ≥ ${Number(strategyConfig.release_risk_est_pnl_min_rr ?? 0).toFixed(2).replace(/\.00$/, '')}R`
            : `Est PnL release ≥ $${Number(strategyConfig.release_risk_est_pnl_min_usdt ?? 0).toFixed(2).replace(/\.00$/, '')}`)
        : null,
    ].filter(Boolean).join(' · ') || 'Gapless Cancel-then-Replace SL protection',
  });

  // Sizing & Portfolio Risk Cap
  const riskPerTradePct = Number(strategyConfig.risk_pct_per_trade ?? 1.0) || 1.0;
  const safeStartingBal = Number(startingBal) || 10000;
  const riskPerTradeUsdt = (safeStartingBal * riskPerTradePct) / 100;
  const maxTotalRiskPct = Number(strategyConfig.max_total_risk_pct ?? 5.0) || 5.0;
  const safeTotalRiskPct = Number(totalRiskPct) || 0;
  const riskAtCap = safeTotalRiskPct >= maxTotalRiskPct;
  const maxOpenTrades = Number(strategyConfig.max_open_trades ?? 3) || 3;
  const singleSlotBottleneck = maxTotalRiskPct <= riskPerTradePct && maxOpenTrades > 1;
  const riskNearCap = safeTotalRiskPct >= maxTotalRiskPct * 0.8 || singleSlotBottleneck;

  riskChecks.push({
    key: 'risk_cap',
    label: 'Position & Portfolio Risk',
    configuredText: `${riskPerTradePct}%/trade ($${riskPerTradeUsdt.toFixed(2)}) · Cap ${maxTotalRiskPct}%`,
    liveText: `${safeTotalRiskPct.toFixed(1)}% / ${maxTotalRiskPct}%`,
    status: riskAtCap ? 'rejected' : riskNearCap ? 'warning' : 'allowed',
    reasonText: riskAtCap
      ? `Total active risk ${safeTotalRiskPct.toFixed(1)}% reached ${maxTotalRiskPct}% cap (new entries blocked)`
      : singleSlotBottleneck
      ? `Warning: max_total_risk_pct (${maxTotalRiskPct}%) ≤ risk_pct_per_trade (${riskPerTradePct}%), capping open trades to 1 despite max_open_trades=${maxOpenTrades}`
      : `Min-notional auto-scale: ${strategyConfig.auto_scale_min_notional !== false ? `ON (max ${strategyConfig.auto_scale_max_overshoot ?? 3}x)` : 'OFF'}${strategyConfig.risk_hardening_enabled ? ` · Hard cap ${strategyConfig.max_single_trade_risk_pct ?? 20}%` : ''}`,
  });

  // Concurrency & Anti-Whipsaw (live lock + disabled + slow-TF guidance)
  const tradesFull = activeTradeCount >= maxOpenTrades;
  const minInterval = strategyConfig.min_trade_interval_min ?? 0;
  const focusedSym = (focusedOpp?.symbol && focusedOpp.symbol !== '---')
    ? focusedOpp.symbol
    : (activeTrade?.symbol || '');
  const awLocks = evaluateStrategyAntiWhipsawLocks(strategyConfig, closedTrades, nowMs);
  const focusedAw = focusedSym
    ? evaluateAntiWhipsawStatus(focusedSym, strategyConfig, closedTrades, nowMs)
    : null;
  const awDisabled = awLocks.disabled;
  const awDelay = awLocks.candleDelay;
  const awTfDelayMin = awLocks.tfDelayMin;
  const awMaxTf = awLocks.maxTf || '4h';
  const awTfsText = awLocks.timeframes.join(',');
  const awConfigSegment = awDisabled
    ? 'AW Disabled (0c/0m)'
    : awLocks.explicitTimeframes
      ? `AW ${awDelay}c${awTfDelayMin > 0 ? `+${awTfDelayMin}m` : ''} [${awTfsText}]`
      : `AW ${awDelay}c${awTfDelayMin > 0 ? `+${awTfDelayMin}m` : ''} (≤${awMaxTf}: ${awTfsText})`;
  const awSlowHint = awLocks.hasSlowLockoutRisk && awLocks.maxPotentialLockMs > 0
    ? ` · Max ${formatDuration(awLocks.maxPotentialLockMs)} lock (cap via Max AW TF = 15m for fast 5m re-entry)`
    : '';
  const freqSummary = `Freq: ${strategyConfig.max_trades_per_period ? `${strategyConfig.max_trades_per_period}/${strategyConfig.trades_period_min || 60}m` : 'Unlimited'} · 24h cap: ${strategyConfig.max_trades_24h || 'Unlimited'}`;

  let awLiveSuffix = 'AW Clear';
  let awStatus = 'allowed';
  let awVerdictLabel = 'ALLOWED';
  let awReasonText = `${freqSummary} · Anti-Whipsaw clear (${awLocks.scopeLabel})${awSlowHint}`;

  if (tradesFull) {
    awStatus = 'rejected';
    awVerdictLabel = 'SLOTS FULL';
    awLiveSuffix = awDisabled
      ? 'AW Off'
      : focusedAw?.locked
        ? 'AW Locked'
        : awLocks.lockedCount > 0
          ? `${awLocks.lockedCount} AW Lock`
          : 'AW Clear';
    awReasonText = `Max open trades reached (${activeTradeCount}/${maxOpenTrades})${focusedAw?.locked ? ` · ${focusedSym} AW locked (${focusedAw.summary})` : ''}${awSlowHint}`;
  } else if (focusedAw?.locked) {
    awStatus = 'warning';
    awVerdictLabel = 'AW LOCKED';
    awLiveSuffix = `Locked ${formatDuration(focusedAw.remainingMs)}`;
    awReasonText = `${focusedSym} locked by Anti-Whipsaw (${focusedAw.summary} · ${awLocks.scopeLabel})${awSlowHint}`;
  } else if (awLocks.lockedCount > 0) {
    const topLock = awLocks.locks[0];
    awStatus = 'warning';
    awVerdictLabel = awLocks.lockedCount === 1 ? '1 AW LOCK' : `${awLocks.lockedCount} AW LOCKS`;
    awLiveSuffix = `${awLocks.lockedCount} AW Locked`;
    awReasonText = `Active AW lock: ${topLock.symbol.replace('USDT', '')} (${topLock.summary})${awLocks.lockedCount > 1 ? ` +${awLocks.lockedCount - 1} more` : ''}${awSlowHint}`;
  } else if (awDisabled) {
    awStatus = 'allowed';
    awVerdictLabel = 'AW OFF';
    awLiveSuffix = 'AW Disabled';
    awReasonText = `Anti-Whipsaw disabled (0c / 0m · immediate re-entry allowed) · ${freqSummary}`;
  }

  riskChecks.push({
    key: 'concurrency_whipsaw',
    label: 'Slots & Anti-Whipsaw',
    configuredText: `Max ${maxOpenTrades} open (${strategyConfig.max_open_trades_per_symbol ?? 1}/sym) · ${awConfigSegment}${minInterval > 0 ? ` · ${minInterval}m cooldown` : ''}${awSlowHint}`,
    liveText: `${activeTradeCount} / ${maxOpenTrades} Open · ${awLiveSuffix}`,
    status: awStatus,
    verdictLabel: awVerdictLabel,
    reasonText: awReasonText,
  });

  // Schedule, TOD & Martingale (only detail if active or noteworthy)
  const windows = strategyConfig.trading_windows || [];
  const todOn = Boolean(strategyConfig.risk_use_tod_stats);
  const martOn = Boolean(strategyConfig.martingale_enabled);
  const guardUsdt = Number(strategyConfig.total_sl_guard_usdt ?? 0);
  const slGuardTight = guardUsdt > 0 && guardUsdt < riskPerTradeUsdt;
  const shortAbsMismatch = entrySide === 'short' && strategyConfig.discovery_mode === 'abs_change_pct';
  const excludedList = Array.isArray(strategyConfig.excluded_symbols) ? strategyConfig.excluded_symbols : [];
  const typoSymbols = excludedList.filter(s => typeof s === 'string' && s.trim().toUpperCase() === 'BTW');

  const configAuditNotes = [];
  if (slGuardTight) {
    configAuditNotes.push(`Session SL Guard ($${guardUsdt}) is below single-trade risk ($${riskPerTradeUsdt.toFixed(0)})`);
  }
  if (shortAbsMismatch) {
    configAuditNotes.push(`Short strategy uses abs_change_pct (can pick gainers to short; prefer signed negative change)`);
  }
  if (typoSymbols.length > 0) {
    configAuditNotes.push(`Possible typo in excluded_symbols: "${typoSymbols.join(', ')}" (did you mean BTC?)`);
  }

  const maxFeeDragPct = Number(strategyConfig.max_fee_drag_pct ?? 5);

  riskChecks.push({
    key: 'guards_extras',
    label: 'Session Guards & Sizing Modifiers',
    configuredText: [
      windows.length > 0 ? `${windows.length} Trading Window(s)` : '24/7 Schedule',
      todOn ? `TOD WinRate ≥ ${strategyConfig.tod_min_winrate ?? 40}%` : null,
      guardUsdt > 0 ? `Session SL Guard $${guardUsdt}` : null,
      maxFeeDragPct > 0 ? `Fee Drag ≤ ${maxFeeDragPct}% of 1R` : 'Fee Drag Gate Off',
      Number(strategyConfig.watchlist_removal_buffer_rank || 0) > 0 ? `Watchlist Buffer ≤#${strategyConfig.watchlist_removal_buffer_rank}` : null,
      Number(strategyConfig.scan_max_spread_pct || 0) > 0 ? `Spread ≤${strategyConfig.scan_max_spread_pct}%` : null,
      Number(strategyConfig.scan_min_listing_age_days || 0) > 0 ? `Age ≥${strategyConfig.scan_min_listing_age_days}d` : null,
      strategyConfig.anti_whipsaw_sl_only ? 'SL-Only Cooldown' : null,
      martOn ? `Martingale ×${strategyConfig.martingale_multiplier ?? 2} (max ${strategyConfig.martingale_max_steps ?? 3})` : null,
    ].filter(Boolean).join(' · '),
    liveText: isStrategyPaused
      ? 'PAUSED'
      : (effectiveGate && effectiveGate !== 'ACTIVE' && effectiveGate !== 'OK'
        ? effectiveGate.toUpperCase()
        : (configAuditNotes.length > 0 ? 'CHECK CONFIG' : 'ALLOWED')),
    status: isStrategyPaused
      ? 'warning'
      : (effectiveGate && effectiveGate !== 'ACTIVE' && effectiveGate !== 'OK'
        ? 'rejected'
        : (configAuditNotes.length > 0 ? 'warning' : 'allowed')),
    reasonText: isStrategyPaused
      ? 'Strategy manually paused'
      : (effectiveGate && effectiveGate !== 'ACTIVE' && effectiveGate !== 'OK')
        ? `Gate blocked: ${effectiveReason || effectiveGate}`
        : configAuditNotes.length > 0
          ? configAuditNotes.join(' · ')
          : `Fee drag cap ${maxFeeDragPct > 0 ? `${maxFeeDragPct}% 1R (SL ≥ ${(0.08 / (maxFeeDragPct / 100)).toFixed(2)}%)` : 'Off'} · Slippage abort ≥ ${strategyConfig.slippage_abort_threshold ?? 1.5}%`,
  });

  return {
    entrySide,
    entryLogic: signalLogic,
    exitLogic,
    scanTf,
    scanThreshold,
    entryRules,
    exitRules,
    riskChecks,
  };
}

export function buildStrategyNarrative({
  isStrategyPaused,
  effectiveGate,
  effectiveReason,
  gateUpdatedAt,
  timeframeDebugItems = [],
  strategyActiveTrades = [],
  bestOpp = {},
  entryMet = false,
  firedCount = 0,
  signalsCount = 0,
  strategyConfig = {},
  isStaticWatchlist = false,
  staticSymbols = [],
  lastScanTs,
  streamAgeSec,
  recentSkipEvent = null,
  activeStage3Block = null,
  closedTrades = [],
  nowMs = Date.now(),
  otherStrategyTrade = null,
  formatTimeAgo,
  formatClockTime,
}) {
  if (isStrategyPaused) {
    return {
      tone: 'warning',
      headline: 'Strategy automation is paused',
      detail: 'New entries are halted while open positions continue monitoring SL ratchets and exit triggers.',
      when: gateUpdatedAt ? `Since ${formatClockTime(gateUpdatedAt)} (${formatTimeAgo(gateUpdatedAt)})` : `Stream ${streamAgeSec}s`,
    };
  }

  if (effectiveGate && effectiveGate !== 'ACTIVE' && effectiveGate !== 'OK') {
    const baseDetail = effectiveReason || 'Entry orders throttled until portfolio/frequency gate clears.';
    const normalized = baseDetail.endsWith('.') ? baseDetail : `${baseDetail}.`;
    return {
      tone: 'danger',
      headline: `Blocked at Risk Guard (${effectiveGate.toUpperCase()})`,
      detail: `${normalized} Scanning & new entries are paused while open positions remain monitored.`,
      when: gateUpdatedAt ? `Triggered ${formatClockTime(gateUpdatedAt)} (${formatTimeAgo(gateUpdatedAt)})` : `Stream ${streamAgeSec}s`,
    };
  }

  const warmingItems = timeframeDebugItems.filter(i => i.isWarming);
  if (warmingItems.length > 0 && strategyActiveTrades.length === 0) {
    const first = warmingItems[0];
    const progressSuffix = first.candles != null && first.required != null ? `: ${first.candles}/${first.required}` : '';
    return {
      tone: 'warning',
      headline: `Warming ${warmingItems.length} candle buffer${warmingItems.length > 1 ? 's' : ''} (${first.label} ${first.tf}${progressSuffix})`,
      detail: 'Historical candles are still populating; technical evaluation unlocks automatically once buffers complete.',
      when: `Stream ${streamAgeSec}s`,
    };
  }

  if (strategyActiveTrades.length > 0) {
    const syms = strategyActiveTrades.map(t => `${t.symbol} ${t.direction}`).slice(0, 3).join(', ');
    const exitCount = (strategyConfig.exit_signals || []).length + (strategyConfig.trigger_candle_exit_enabled ? 1 : 0);
    const slSummary = formatStopLossDescriptor(strategyConfig).compactText;
    const tpSummary = formatTakeProfitDescriptor(strategyConfig).compactText;
    return {
      tone: 'positive',
      headline: `Managing ${strategyActiveTrades.length} active position${strategyActiveTrades.length > 1 ? 's' : ''} (${syms})`,
      detail: `Monitoring ${exitCount} exit rule${exitCount === 1 ? '' : 's'} & ${slSummary} SL (${tpSummary}).`,
      when: `Live feed ${streamAgeSec}s`,
    };
  }

  const hasCand = bestOpp && bestOpp.symbol && bestOpp.symbol !== '---';
  if (otherStrategyTrade && (!hasCand || otherStrategyTrade.symbol === bestOpp.symbol)) {
    const holder = otherStrategyTrade.strategy_label || 'another strategy';
    const holderDir = String(otherStrategyTrade.direction || 'OPEN').toUpperCase();
    return {
      tone: 'warning',
      headline: `${otherStrategyTrade.symbol} held by ${holder} (${holderDir})`,
      detail: hasCand
        ? `Live signals continue evaluating (${firedCount}/${signalsCount} fired), but new entries on ${otherStrategyTrade.symbol} pause until that position closes.`
        : `Another strategy holds an open ${holderDir} position on ${otherStrategyTrade.symbol}; new entries pause until it closes.`,
      when: lastScanTs ? `Last scan ${formatTimeAgo(lastScanTs)}` : `Live ${streamAgeSec}s`,
    };
  }

  const focusedAwNarrative = hasCand ? evaluateAntiWhipsawStatus(bestOpp.symbol, strategyConfig, closedTrades, nowMs) : null;
  if (hasCand && focusedAwNarrative?.locked) {
    return {
      tone: 'warning',
      headline: `${bestOpp.symbol} paused by Anti-Whipsaw (${focusedAwNarrative.blockingReason})`,
      detail: `Re-entry locked for ${formatDuration(focusedAwNarrative.remainingMs)} (${focusedAwNarrative.scopeLabel}).`,
      when: lastScanTs ? `Last scan ${formatTimeAgo(lastScanTs)}` : `Live ${streamAgeSec}s`,
    };
  }

  if (entryMet && hasCand) {
    if (activeStage3Block) {
      const blockReason = String(activeStage3Block.reason || 'Entry held by Stage 3 risk/cooldown check').trim();
      const cleanedReason = blockReason
        .replace(/^[^:]+:\s*Entry skipped\s*-\s*/i, '')
        .replace(/^Entry skipped\s*-\s*/i, '')
        .trim() || blockReason;
      return {
        tone: 'warning',
        headline: `${bestOpp.symbol} signals ready — held at Stage 3`,
        detail: `All required signals fired (${firedCount}/${signalsCount}), but Stage 3 skipped entry: ${cleanedReason}`,
        when: activeStage3Block.logTs
          ? `Skipped ${formatTimeAgo(activeStage3Block.logTs)}`
          : (lastScanTs ? `Scanned ${formatTimeAgo(lastScanTs)}` : `Live ${streamAgeSec}s`),
      };
    }
    return {
      tone: 'positive',
      headline: `Entry criteria satisfied on ${bestOpp.symbol} (${(bestOpp.dir || 'LONG').toUpperCase()})`,
      detail: `All required signals fired (${firedCount}/${signalsCount}); passing through Stage 3 SL bounds & risk sizing.`,
      when: lastScanTs ? `Scanned ${formatTimeAgo(lastScanTs)}` : `Live ${streamAgeSec}s`,
    };
  }

  if (hasCand) {
    const sigRes = bestOpp.signalResult || {};
    const rejectedEntry = Object.entries(sigRes.signals || {}).find(([, d]) => d?.rejected || d?.status === 'blocked');
    if (rejectedEntry) {
      return {
        tone: 'warning',
        headline: `${bestOpp.symbol} signal rejected (${formatSignalLabel(rejectedEntry[0])})`,
        detail: rejectedEntry[1]?.description || 'Candidate crossed technical trigger but failed secondary filter.',
        when: lastScanTs ? `Last scan ${formatTimeAgo(lastScanTs)}` : `Live ${streamAgeSec}s`,
      };
    }

    const staleEntry = Object.entries(sigRes.signals || {}).find(([k, d]) => {
      if (!d || d.fired || d.rejected || d.status === 'blocked' || d.insufficientData) return false;
      if (d.status === 'stale') return true;
      const base = getBaseSignalType(k);
      if (base === 'ema_dual_cross' || base === 'ema_cross' || base === 'ema_price_cross') {
        const v = Number(d.value);
        const t = Number(d.threshold);
        const dir = String(bestOpp.dir || bestOpp.direction || 'LONG').toUpperCase();
        if (Number.isFinite(v) && Number.isFinite(t)) {
          return dir === 'SHORT' ? v < t : v > t;
        }
      }
      return false;
    });
    if (staleEntry && (firedCount === 0 || (strategyConfig.signal_logic || 'all').toLowerCase() === 'all')) {
      return {
        tone: 'warning',
        headline: `${bestOpp.symbol} ${formatSignalLabel(staleEntry[0])} already crossed (needs reset)`,
        detail: staleEntry[1]?.description || 'Fast/Slow already on target side from a prior candle — does not pass until cross resets.',
        when: lastScanTs ? `Last scan ${formatTimeAgo(lastScanTs)}` : `Live ${streamAgeSec}s`,
      };
    }

    const oppPct = Math.abs(Number(bestOpp.pct || 0));
    const thr = Number(strategyConfig.scan_pct_threshold ?? 2.0);
    const prox = Number(bestOpp.proximity ?? 0);
    const waitReason = oppPct < thr
      ? `Velocity ${oppPct.toFixed(2)}% below ±${thr}% threshold`
      : `${firedCount}/${signalsCount} entry signals fired — waiting for remaining triggers`;

    return {
      tone: 'neutral',
      headline: `Closest candidate: ${bestOpp.symbol} (${prox > 0 ? `${prox}% ready` : 'watching'})`,
      detail: waitReason,
      when: lastScanTs ? `Last scan ${formatTimeAgo(lastScanTs)}` : `Live ${streamAgeSec}s`,
    };
  }

  const isMacdWatchlist =
    strategyConfig.discovery_mode === 'macd_div_conv' ||
    Boolean(strategyConfig.macd_watchlist_ranking_enabled);
  const macdTf = (strategyConfig.macd_watchlist_interval && strategyConfig.macd_watchlist_interval !== 'default')
    ? strategyConfig.macd_watchlist_interval
    : (strategyConfig.scan_interval || '15m');

  const discoveryModeLabels = {
    change_pct: '24h change',
    abs_change_pct: '24h move',
    top_gainers: 'top gainers',
    top_losers: 'top losers',
    volume: 'volume',
    volatility: 'volatility',
    momentum: 'momentum',
    macd_div_conv: 'MACD Div/Conv',
  };
  const scanSize = Number(strategyConfig.watchlist_size || 15);
  const rawMode = String(strategyConfig.discovery_mode || 'volume');
  const friendlyMode = discoveryModeLabels[rawMode] || rawMode.replace(/_/g, ' ');

  return {
    tone: recentSkipEvent ? 'warning' : 'neutral',
    headline: isStaticWatchlist
      ? `Monitoring ${staticSymbols.length} static symbol${staticSymbols.length === 1 ? '' : 's'} on ${strategyConfig.scan_interval || '5m'}${isMacdWatchlist ? ` · MACD Div/Conv (${macdTf})` : ''}`
      : strategyConfig.discovery_mode === 'macd_div_conv'
        ? `Ranking top ${scanSize} pair${scanSize === 1 ? '' : 's'} by MACD Div/Conv (${macdTf})`
        : `Scanning top ${scanSize} pair${scanSize === 1 ? '' : 's'} by ${friendlyMode} on ${strategyConfig.scan_interval || '5m'}`,
    detail: recentSkipEvent
      ? `Last candidate ${recentSkipEvent.symbol} skipped: ${recentSkipEvent.shortReason}`
      : isMacdWatchlist
        ? `Ranking by MACD Div/Conv score >= ${strategyConfig.macd_watchlist_min_score ?? 55}${strategyConfig.macd_watchlist_follow_direction !== false ? ' & following ranked pattern direction' : ''} before running ${signalsCount} entry signal${signalsCount === 1 ? '' : 's'}.`
        : `Waiting for ±${strategyConfig.scan_pct_threshold ?? 2.0}% velocity expansion before running ${signalsCount} entry signal${signalsCount === 1 ? '' : 's'}.`,
    when: recentSkipEvent?.timestamp
      ? `Skipped ${formatTimeAgo(recentSkipEvent.timestamp)}`
      : (lastScanTs ? `Last scan ${formatTimeAgo(lastScanTs)}` : `Live ${streamAgeSec}s`),
  };
}

const DETAIL_KEY_LABELS = {
  entryPrice: 'Entry Price',
  entry_price: 'Entry Price',
  exitPrice: 'Exit Price',
  exit_price: 'Exit Price',
  initialSl: 'Initial SL',
  initial_sl: 'Initial SL',
  currentSl: 'Active SL',
  current_sl: 'Active SL',
  sl_dist_pct: 'SL Distance',
  slDistPct: 'SL Distance',
  tp: 'Take Profit',
  tp_ratio: 'Target R:R',
  pnl: 'PnL',
  pnl_pct: 'PnL %',
  fees: 'Total Fees',
  realizedFee: 'Commission',
  fundingFee: 'Funding Fee',
  rr: 'R:R',
  exit_rr: 'Exit R:R',
  exitRr: 'Exit R:R',
  max_rr_achieved: 'Peak R:R',
  exit_reason: 'Exit Reason',
  entry_reason: 'Entry Reason',
  timeframe: 'Timeframe',
  tf: 'Timeframe',
  value: 'Live Value',
  threshold: 'Threshold',
  direction: 'Direction',
  dir: 'Direction',
  pct: '24h / Window Δ',
  proximity: 'Proximity',
  firedSignals: 'Fired Signals',
  missingSignals: 'Missing Signals',
  risk_usdt: 'Risk Exposure',
  riskUsdt: 'Risk Exposure',
  initial_risk_usdt: 'Initial Risk',
  candles: 'Candles',
  required: 'Required',
};

const HIDDEN_DETAIL_KEYS = new Set(['id', 'tradeId', 'sessionId', 'ts_ms', '_fingerprint']);

/**
 * Formats an entry from item.details into clean human-readable label and value.
 * Returns null if the entry should be omitted (nullish, plain object, or internal ID).
 */
export function formatDiagnosticDetailEntry(key, value) {
  if (HIDDEN_DETAIL_KEYS.has(key)) return null;
  if (value === undefined || value === null || (typeof value === 'object' && !Array.isArray(value))) return null;

  const label = DETAIL_KEY_LABELS[key] || key
    .replace(/_/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\b\w/g, (c) => c.toUpperCase());

  if (Array.isArray(value)) {
    const joined = value.filter(Boolean).map(v => formatSignalLabel(String(v))).join(', ');
    return joined ? { label, value: joined } : null;
  }

  if (typeof value === 'boolean') {
    return { label, value: value ? 'Yes' : 'No' };
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    if (
      key === 'pnl' ||
      key === 'fees' ||
      key === 'realizedFee' ||
      key === 'fundingFee' ||
      key === 'risk_usdt' ||
      key === 'riskUsdt' ||
      key === 'initial_risk_usdt'
    ) {
      return { label, value: `${value >= 0 ? '' : '-'}$${Math.abs(value).toFixed(2)}` };
    }
    if (key.endsWith('_pct') || key === 'pct' || key === 'proximity' || key === 'slDistPct') {
      return { label, value: `${value.toFixed(2)}%` };
    }
    if (key === 'rr' || key === 'exit_rr' || key === 'exitRr' || key === 'max_rr_achieved' || key === 'tp_ratio') {
      return { label, value: `${value >= 0 ? '+' : ''}${value.toFixed(2)}R` };
    }
    if (key.toLowerCase().includes('price') || key.toLowerCase().includes('sl') || key === 'tp') {
      return { label, value: value >= 1 ? value.toFixed(4).replace(/\.?0+$/, '') : value.toPrecision(5) };
    }
    return { label, value: Number.isInteger(value) ? String(value) : value.toFixed(4).replace(/\.?0+$/, '') };
  }

  const str = String(value).trim();
  return str ? { label, value: str } : null;
}

/**
 * Formats an array of decision log entries for clipboard export (Visible / Filtered / All).
 */
export function formatDecisionLogsForCopy(
  items = [],
  {
    strategyLabel = 'Strategy',
    scope = 'filtered',
    totalAvailable = items.length,
    filters = undefined,
  } = {},
) {
  const safeItems = Array.isArray(items) ? items : [];
  const entries = safeItems.map((item) => {
    const ms = typeof item?.timestamp === 'number'
      ? item.timestamp
      : (item?.timestamp ? new Date(item.timestamp).getTime() : NaN);
    const iso = Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null;
    return {
      timestamp: iso,
      outcome: item?.outcome ?? 'waiting',
      stage: item?.stage ?? '',
      symbol: item?.symbol ?? '---',
      ...(item?.direction ? { direction: String(item.direction).toUpperCase() } : {}),
      title: item?.title ?? '',
      reason: item?.reason ?? '',
      ...(item?.details ? { details: item.details } : {}),
    };
  });

  return JSON.stringify(
    {
      strategy: strategyLabel,
      scope,
      count: entries.length,
      totalAvailable,
      ...(filters ? { filters } : {}),
      exportedAt: new Date().toISOString(),
      entries,
    },
    null,
    2,
  );
}

/**
 * Determines whether a cached Stage 3 skip/cooldown log entry is still active.
 * Prevents stale blocks from sticking forever when oppLastUpdate is missing/0
 * or after an explicit cooldown duration has expired.
 */
export function isStage3BlockActive(block, nowCheck, oppLastUpdate) {
  if (!block || !block.logTs) return false;
  const now = Number(nowCheck) > 0 ? Number(nowCheck) : Date.now();
  const expiresAt = Number(block.expiresAt || 0);
  if (expiresAt > 0 && now < expiresAt) return true;
  if (block.hasExplicitDuration) return false;
  const oppTs = Number(oppLastUpdate || 0);
  if (oppTs > 0 && now - block.logTs <= 120_000 && block.logTs >= oppTs - 15_000) {
    return true;
  }
  return false;
}

