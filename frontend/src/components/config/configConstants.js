import { CONFIG_LIMITS } from '../../constants/configLimits.js'
import { isSignalLayer } from '../../utils/signalIdentity.js'
import { trimExclusiveGroupToSingle } from '../../utils/entrySignalGroups.js'
import { TAB_SECTION_DEFAULTS } from '../../utils/configSectionOrder.js'
import { formatStopLossDescriptor, formatTakeProfitDescriptor } from '../../utils/strategySummary.js'
import { sanitizeStrategyLabel } from '../../utils/smartStrategyNaming.js'

export const EMPTY_ARRAY = Object.freeze([]);
export const EMPTY_OBJECT = Object.freeze({});
export const fmtUSD = (v) => `$${Number(v || 0).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export const TAB_ERROR_MAP = {
  slippage_warning_threshold: 'risk',
  max_fee_drag_pct: 'risk',
  release_risk_est_pnl_min_usdt: 'risk',
  release_risk_est_pnl_min_rr: 'risk',
  scan_interval: 'scan',
  discovery_mode: 'scan',
  scan_lookback: 'scan',
  scan_mode: 'scan',
  trading_mode: 'env',
  risk_pct_per_trade: 'risk',
  risk_scaling_mode: 'risk',
  adaptive_scale_max_total_risk: 'risk',
  martingale_multiplier: 'risk',
  martingale_reset_threshold_pct: 'risk',
  martingale_max_steps: 'risk',
  martingale_post_reset_behavior: 'risk',
  anti_martingale_multiplier: 'risk',
  anti_martingale_max_steps: 'risk',
  anti_martingale_max_risk_pct: 'risk',
  cold_throttle_step_factor: 'risk',
  cold_throttle_min_multiplier: 'risk',
  cold_throttle_recovery_wins: 'risk',
  regime_window_trades: 'risk',
  regime_pf_boost_threshold: 'risk',
  regime_pf_cut_threshold: 'risk',
  regime_wr_boost_pct: 'risk',
  regime_boost_multiplier: 'risk',
  regime_throttle_multiplier: 'risk',
  regime_max_risk_pct: 'risk',
  kelly_fraction: 'risk',
  kelly_window_trades: 'risk',
  kelly_min_risk_pct: 'risk',
  kelly_max_risk_pct: 'risk',
  max_open_trades: 'risk',
  sl_distance_pct: 'risk',
  scanner_weights_momentum: 'scan',
  scanner_weights_volatility: 'scan',
  scanner_weights_trend: 'scan',
  scanner_signal_depth: 'scan',
};

export const SECTION_ERROR_MAP = {
  scan_interval: 'scan_global',
  discovery_mode: 'scan_global',
  scan_lookback: 'scan_global',
  scan_mode: 'scan_global',
  scanner_weights_momentum: 'scan_global',
  scanner_weights_volatility: 'scan_global',
  scanner_weights_trend: 'scan_global',
  scanner_signal_depth: 'scan_global',
  slippage_warning_threshold: 'risk_guards',
  max_fee_drag_pct: 'risk_guards',
  release_risk_est_pnl_min_usdt: 'risk_guards',
  release_risk_est_pnl_min_rr: 'risk_guards',
  risk_pct_per_trade: 'risk_guards',
  max_open_trades: 'risk_guards',
  risk_scaling_mode: 'risk_martingale',
  adaptive_scale_max_total_risk: 'risk_martingale',
  martingale_multiplier: 'risk_martingale',
  martingale_reset_threshold_pct: 'risk_martingale',
  martingale_max_steps: 'risk_martingale',
  martingale_post_reset_behavior: 'risk_martingale',
  anti_martingale_multiplier: 'risk_martingale',
  anti_martingale_max_steps: 'risk_martingale',
  anti_martingale_max_risk_pct: 'risk_martingale',
  cold_throttle_step_factor: 'risk_martingale',
  cold_throttle_min_multiplier: 'risk_martingale',
  cold_throttle_recovery_wins: 'risk_martingale',
  regime_window_trades: 'risk_martingale',
  regime_pf_boost_threshold: 'risk_martingale',
  regime_pf_cut_threshold: 'risk_martingale',
  regime_wr_boost_pct: 'risk_martingale',
  regime_boost_multiplier: 'risk_martingale',
  regime_throttle_multiplier: 'risk_martingale',
  regime_max_risk_pct: 'risk_martingale',
  kelly_fraction: 'risk_martingale',
  kelly_window_trades: 'risk_martingale',
  kelly_min_risk_pct: 'risk_martingale',
  kelly_max_risk_pct: 'risk_martingale',
  sl_distance_pct: 'risk_sl',
  trading_mode: 'adv_env',
};

export const TAB_LABELS = {
  summary: 'Active',
  scan: 'Scanner',
  strategy: 'Strategy',
  risk: 'Risk',
  env: 'Environment',
  presets: 'Presets',
};

export const EDITOR_TABS = new Set(['summary', 'scan', 'strategy', 'risk', 'env']);

export const SECTION_LABELS = {
  scan_general: 'Scanner → General',
  scan_htf_cross: 'Scanner → HTF Cross',
  scan_macd_ranking: 'Scanner → MACD Div/Conv',
  scan_global: 'Scanner → Global Scanner',
  scan_watchlist: 'Scanner → Watchlist',
  scan_exclusion: 'Scanner → Exclusions',
  strategy_entry: 'Strategy → Entry Signals',
  strategy_params: 'Strategy → Signal Params',
  strategy_exit: 'Strategy → Exit Signals',
  strategy_whipsaw: 'Strategy → Anti-Whipsaw',
  strategy_knife: 'Strategy → Knife Catch',
  strategy_timeframes: 'Strategy → Timeframes',
  risk_guards: 'Risk → Capital Guards',
  risk_martingale: 'Risk → Adaptive Risk & Streak Sizing',
  risk_sl: 'Risk → Stop Loss Strategy',
  risk_tp: 'Risk → Take Profit & Trailing',
  risk_temporal: 'Risk → Session & Cooldowns',
  adv_env: 'Environment → Execution Environment',
  adv_capital: 'Environment → Capital Allocation',
};

export const findTabForSectionId = (sectionId) => {
  if (!sectionId) return null;
  for (const [tabId, ids] of Object.entries(TAB_SECTION_DEFAULTS)) {
    if (ids.includes(sectionId)) return tabId;
  }
  return null;
};

export const formatLastEditedLabel = (loc) => {
  if (!loc || !loc.tab || !EDITOR_TABS.has(loc.tab)) return 'Active';
  if (loc.sectionId && SECTION_LABELS[loc.sectionId]) {
    return SECTION_LABELS[loc.sectionId];
  }
  return TAB_LABELS[loc.tab] || 'Active';
};

export const readStoredLastEditedLocation = () => {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem('config_last_edited_location') : null;
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.tab === 'string' && EDITOR_TABS.has(parsed.tab)) {
        return {
          tab: parsed.tab,
          sectionId: typeof parsed.sectionId === 'string' ? parsed.sectionId : null,
        };
      }
    }
  } catch {}
  return { tab: 'summary', sectionId: null };
};

export const SIGNALS = [
  ['momentum_pct', '% Momentum', 'Entry when momentum exceeds threshold.'],
  ['breakout_hl', 'Breakout H/L', 'Entry when price breaks highest high or lowest low.'],
  ['ema_price_cross', 'EMA Price Cross', 'Entry when price crosses EMA.'],
  ['ema_dual', 'EMA Dual', 'Entry when fast EMA is favorable to slow EMA.'],
  ['ema_dual_cross', 'EMA Dual Cross', 'Entry when fast EMA crosses slow EMA.'],
  ['ema_close', 'EMA Close', 'Entry when candle closes favorable side of EMA.'],
  ['ema_dual_close', 'EMA Dual Close', 'Entry when fast EMA is favorable to slow EMA at candle close.'],
  ['ma', 'MA Cross', 'Entry when price crosses simple Moving Average.'],
  ['engulfing', 'Engulfing', 'Entry on bullish or bearish engulfing pattern.'],
  ['macd_impulse', 'MACD Impulse', 'Phase 4 momentum pullback entry.'],
  ['macd_fade', 'MACD Fade', 'Phase 5 momentum exit when histogram weakens.'],
  ['macd_pbc', 'MACD PBC', 'Premium Pullback-to-Continuation pullback entry.'],
  ['macd_divergence', 'MACD Div / Conv', 'Optional zero-API-weight Regular/Hidden MACD Divergence & Convergence pattern scorer (0-100).'],
  ['supertrend', 'Supertrend', 'Entry & Exit trend follower based on ATR.'],
  ['knife_catch', 'Knife Catch', 'Velocity ROC & wick rejection burst entry.'],
  ['htf_breakout', 'HTF / Prev-Day Breakout', 'Trigger candle close vs higher-timeframe extreme (e.g. 1h close > prev 1d high).'],
  ['trigger_candle_exit', 'Trigger Candle Exit', 'Exit when candle closes beyond trigger candle low (long) or high (short), or ±N surrounding candles.'],
  ['efficiency_ratio', 'Efficiency Ratio (ER)', 'Kaufman trend-efficiency filter/signal (0 = chop, 1 = clean directional move). Zero extra API weight.'],
  ['noise_band', 'Noise Band Breakout', 'Volatility-adjusted intraday noise channel breakout above/below anchor (day open, rolling open, or prev close).'],
  ['momentum_pullback', 'Momentum Pullback', '3-stage continuation entry: N-bar impulse breakout -> pullback toward EMA -> trigger close with volume expansion.'],
  ['adx', 'ADX Trend Strength', 'Wilder ADX (14) trend strength filter (>23 trending) with optional +DI/-DI directional alignment.'],
  ['choppiness', 'Choppiness Index', 'Anti-chop regime gauge (0–100; lower = trendier, <=45 trending, >=61.8 choppy).'],
  ['ema_slope', 'EMA Slope Alignment', 'Higher-timeframe EMA slope gate confirming upward/downward directional tilt.'],
  ['atr_percentile', 'ATR Percentile Band', 'Volatility window filter passing only when current ATR percentile sits inside [min–max] (e.g. 30–90).'],
  ['relative_volume', 'Relative Volume (RVOL)', 'Entry volume confirmation requiring current candle volume >= multiplier x rolling average (e.g. 1.3x).'],
  ['vwap_filter', 'VWAP Trend / Pullback Filter', 'Institutional fair-value filter: require price on VWAP trend side, within pullback band, or fresh VWAP reclaim.'],
  ['bnf_deviation', 'BNF MA Deviation', 'Mean-reversion swing entry: >=20% below 25/20-day MA with volume spike & wick/steady selling exhaustion.'],
  ['bnf_ma_exit', 'BNF MA Reversion Exit', 'Primary exit target near the 25/20-day MA (0% deviation) with early momentum-stall exit detection.'],
  ['ma_compression', 'MA-Compression Squeeze (EMA/SMA)', 'Optional volatility squeeze breakout: tight flat fast/slow MA ribbon + dry prior volume + breakout RVOL. As exit, trails behind the fast MA.'],
]

export const getBaseSignalType = (signalType) => {
  if (SIGNALS.some(s => s[0] === signalType)) return signalType;
  const lastUnderscore = signalType.lastIndexOf('_');
  if (lastUnderscore > 0) {
    const potentialBase = signalType.substring(0, lastUnderscore);
    if (SIGNALS.some(s => s[0] === potentialBase)) {
      return potentialBase;
    }
  }
  return signalType;
};

export const getSignalParamsSchema = (sigKey, baseType, isEntry = true, isExit = true) => {
  const suffix = sigKey === baseType ? '' : sigKey.substring(baseType.length); // e.g. '_2'
  const schema = [];

  const addParam = (baseParamKey, type, defaultValue, opts = null, attrs = {}, label = null) => {
    let paramKey = baseParamKey;
    if (suffix) {
      if (baseParamKey.startsWith(baseType)) {
        paramKey = sigKey + baseParamKey.substring(baseType.length); // e.g. 'supertrend_2_period'
      } else {
        paramKey = `${baseParamKey}${suffix}`; // e.g. 'ema_period_2'
      }
    }
    schema.push({
      key: `signal_params_${paramKey}`,
      baseParamKey,
      type,
      defaultValue,
      opts,
      attrs,
      label: label || baseParamKey.replace(/_/g, ' ').toUpperCase()
    });
  };

  const PULLBACK_MODE_OPTS = [
    { value: 'zero_trough', label: 'Zero-Line Troughs (Color Flips)' },
    { value: 'slope_pullback', label: 'Histogram Slope Pullbacks' },
  ];

  if (baseType === 'ma') {
    addParam('ma_period', 'number', 20, null, { min: 1 }, 'MA Period');
  } else if (['ema', 'ema_cross', 'ema_price_cross', 'ema_close'].includes(baseType)) {
    addParam('ema_period', 'number', 12, null, { min: 1 }, 'EMA Period');
    if (isEntry || (!isEntry && !isExit)) addParam('entry_ema_period', 'number', 12, null, { min: 1 }, 'Entry Period');
    if (isExit || (!isEntry && !isExit)) addParam('exit_ema_period', 'number', 12, null, { min: 1 }, 'Exit Period');
  } else if (['ema_dual', 'ema_dual_cross', 'ema_dual_close'].includes(baseType)) {
    if (isEntry || (!isEntry && !isExit)) {
      addParam('entry_ema_fast', 'number', 9, null, { min: 1 }, 'Entry Fast');
      addParam('entry_ema_slow', 'number', 21, null, { min: 1 }, 'Entry Slow');
    }
    if (isExit || (!isEntry && !isExit)) {
      addParam('exit_ema_fast', 'number', 9, null, { min: 1 }, 'Exit Fast');
      addParam('exit_ema_slow', 'number', 21, null, { min: 1 }, 'Exit Slow');
    }
    addParam('ema_dual_macd_filter', 'boolean', false, null, {}, 'MACD Filter');
    addParam('macd_fast', 'number', 12, null, { min: 1 }, 'MACD Fast');
    addParam('macd_slow', 'number', 26, null, { min: 1 }, 'MACD Slow');
    addParam('macd_signal', 'number', 9, null, { min: 1 }, 'MACD Signal');
    if (isEntry || (!isEntry && !isExit)) {
      addParam(`${baseType}_max_pullbacks`, 'number', 0, null, { min: 0, max: 20, step: 1 }, 'Max Pullbacks After Cross');
      addParam(`${baseType}_pullback_mode`, 'text', 'zero_trough', PULLBACK_MODE_OPTS, {}, 'Pullback Count Mode');
    }
  } else if (baseType === 'engulfing') {
    addParam('engulfing_lookback', 'number', 1, null, { min: 1, max: 20 }, 'Search Window');
    addParam('engulfing_streak', 'number', 1, null, { min: 1, max: 10 }, 'Required Streak');
    addParam('engulfing_mode', 'text', 'range', [
      { value: 'range', label: 'Range (H/L)' },
      { value: 'body', label: 'Body (O/C)' },
      { value: 'strict', label: 'Strict (Both)' },
      { value: 'close_range', label: 'Close > H/L (Closed)' },
      { value: 'close_body', label: 'Close > Body (Closed)' },
      { value: 'soft_range', label: 'Partial Range (Close > H/L)' },
      { value: 'soft_body', label: 'Partial Body (Close > Body)' }
    ], {}, 'Engulfing Mode');
    addParam('engulfing_timing', 'text', 'is_opportunity', [
      { value: 'is_opportunity', label: 'Is Opportunity' },
      { value: 'after_opportunity', label: 'After Opportunity' }
    ], {}, 'Timing');
    addParam('engulfing_sequential', 'boolean', true, null, {}, 'Sequential');
    addParam('engulfing_require_opposite', 'boolean', true, null, {}, 'Require Opposite Prior Candle');
    addParam('engulfing_volume_confirm', 'boolean', false, null, {}, 'Vol Confirmation');
    addParam('engulfing_max_expansion_pct', 'number', 0, null, { min: 0, max: 100, step: 0.5 }, 'Max Expansion Cap %');
  } else if (['macd_impulse', 'macd_fade', 'macd_pbc', 'macd_divergence', 'macd_convergence'].includes(baseType)) {
    addParam('macd_fast', 'number', 12, null, { min: 1 }, 'MACD Fast');
    addParam('macd_slow', 'number', 26, null, { min: 1 }, 'MACD Slow');
    addParam('macd_signal', 'number', 9, null, { min: 1 }, 'MACD Signal');
    if (sigKey.includes('impulse')) {
      addParam('macd_strict_expansion', 'boolean', true, null, {}, 'Strict Expanding');
      addParam('macd_impulse_max_entry_candle', 'number', 2, [
        { value: 1, label: 'First color-change candle only' },
        { value: 2, label: 'First or second color-change candle' },
      ], {}, 'Latest Entry Candle');
      addParam('macd_impulse_second_candle_engulf', 'text', 'off', [
        { value: 'off', label: 'Off (Standard)' },
        { value: 'close_range', label: 'Close > 1st H/L' },
        { value: 'range', label: 'Full Range (H/L)' },
        { value: 'body', label: 'Body (O/C)' },
      ], {}, '2nd Candle Engulf');
      addParam('macd_impulse_first_candle_engulf_opposite', 'boolean', false, null, {}, 'Allow 1st Candle if Engulfs Opposite');
      addParam('macd_impulse_first_candle_engulf_any', 'boolean', false, null, {}, 'Allow 1st Candle if Engulfs Prev (Any Dir)');
      if (isEntry || (!isEntry && !isExit)) {
        addParam('macd_impulse_max_pullbacks', 'number', 0, null, { min: 0, max: 20, step: 1 }, 'Max Pullbacks After EMA Dual');
        addParam('macd_impulse_pullback_mode', 'text', 'zero_trough', PULLBACK_MODE_OPTS, {}, 'Pullback Count Mode');
      }
    }
    if (sigKey.includes('pbc')) {
      addParam('macd_pbc_trend_ema', 'number', 50, null, { min: 1 }, 'PBC Trend EMA');
      addParam('macd_pbc_lookback', 'number', 10, null, { min: 1 }, 'PBC Lookback');
      addParam('macd_pbc_max_continuation', 'number', 2, null, { min: 1, max: 50 }, 'Max Continuation Window');
      if (isEntry || (!isEntry && !isExit)) {
        addParam('macd_pbc_max_pullbacks', 'number', 0, null, { min: 0, max: 20, step: 1 }, 'Max Pullbacks After EMA Dual');
        addParam('macd_pbc_pullback_mode', 'text', 'slope_pullback', PULLBACK_MODE_OPTS, {}, 'Pullback Count Mode');
      }
    }
    if (sigKey.includes('divergence') || sigKey.includes('convergence')) {
      addParam('macd_div_mode', 'text', sigKey.includes('convergence') ? 'convergence' : 'all', [
        { value: 'all', label: 'All (Reg + Hid + Conv)' },
        { value: 'regular', label: 'Regular Divergence Only' },
        { value: 'hidden', label: 'Hidden Divergence Only' },
        { value: 'convergence', label: 'Convergence / Coil Only' },
      ], {}, 'Pattern Mode');
      addParam('macd_div_min_score', 'number', 65, null, { min: 0, max: 100, step: 5 }, 'Min Score (0-100)');
      addParam('macd_div_pivot_window', 'number', 3, [
        { value: 2, label: '2 bars (Tight)' },
        { value: 3, label: '3 bars (Balanced)' },
        { value: 5, label: '5 bars (Wide)' },
      ], {}, 'Pivot Sensitivity');
      if (isEntry || (!isEntry && !isExit)) {
        addParam(`${baseType}_max_pullbacks`, 'number', 0, null, { min: 0, max: 20, step: 1 }, 'Max Pullbacks After EMA Dual');
        addParam(`${baseType}_pullback_mode`, 'text', 'zero_trough', PULLBACK_MODE_OPTS, {}, 'Pullback Count Mode');
      }
    }
  } else if (baseType === 'supertrend') {
    addParam('supertrend_period', 'number', 10, null, { min: 1, max: 39 }, 'ATR Period');
    addParam('supertrend_multiplier', 'number', 3, null, { min: 0.1, step: 0.1 }, 'Multiplier');
    addParam('supertrend_mode', 'text', 'trend', [
      { value: 'trend', label: 'Trend State' },
      { value: 'crossover', label: 'Crossover Trigger' }
    ], {}, 'Supertrend Mode');
  } else if (['htf_breakout', 'prev_day_breakout'].includes(baseType)) {
    addParam('htf_breakout_ref_timeframe', 'text', '1d', [
      { value: '15m', label: '15m' },
      { value: '30m', label: '30m' },
      { value: '1h', label: '1h' },
      { value: '2h', label: '2h' },
      { value: '4h', label: '4h' },
      { value: '6h', label: '6h' },
      { value: '8h', label: '8h' },
      { value: '12h', label: '12h' },
      { value: '1d', label: '1d (Daily)' },
      { value: '3d', label: '3d' },
      { value: '1w', label: '1w (Weekly)' },
    ], {}, 'Ref Timeframe');
    addParam('htf_breakout_trigger_timeframe', 'text', '1h', [
      { value: 'default', label: 'Default (Scan TF)' },
      { value: '1m', label: '1m' },
      { value: '3m', label: '3m' },
      { value: '5m', label: '5m' },
      { value: '15m', label: '15m' },
      { value: '30m', label: '30m' },
      { value: '1h', label: '1h (Hourly)' },
      { value: '2h', label: '2h' },
      { value: '4h', label: '4h' },
    ], {}, 'Trigger Timeframe');
    addParam('htf_breakout_mode', 'text', 'close_break', [
      { value: 'close_break', label: 'Close > Extreme (1h Close)' },
      { value: 'closed_candle_confirm', label: 'Confirmed Closed Candle' },
      { value: 'wick_break', label: 'Live Wick / Touch' },
    ], {}, 'Breakout Mode');
    addParam('htf_breakout_reference_level', 'text', 'high_low', [
      { value: 'high_low', label: 'High / Low (Wicks)' },
      { value: 'open_close_body', label: 'Body (Open / Close)' },
      { value: 'close_only', label: 'Close Only' },
    ], {}, 'Reference Level');
    addParam('htf_breakout_lookback', 'number', 1, null, { min: 1, max: 30 }, 'Ref Lookback (Bars)');
    addParam('htf_breakout_buffer_pct', 'number', 0, null, { min: 0, max: 10, step: 0.05 }, 'Breakout Buffer %');
    addParam('htf_breakout_max_expansion_pct', 'number', 0, null, { min: 0, max: 100, step: 0.1 }, 'Max Expansion Cap (% of Ref)');
  }

  if (baseType === 'trigger_candle_exit') {
    addParam('trigger_candle_exit_n', 'number', 0, null, { min: 0, max: 20 }, 'Surrounding Candles (±N)');
    addParam('trigger_candle_exit_offset_mode', 'text', 'prev_and_next', [
      { value: 'prev_and_next', label: 'Prev & Next (±N)' },
      { value: 'prev_only', label: 'Previous Only (-N)' },
      { value: 'next_only', label: 'Next Only (+N)' },
    ], {}, 'Window Direction');
    addParam('trigger_candle_exit_mode', 'text', 'close', [
      { value: 'close', label: 'Candle Close' },
      { value: 'wick', label: 'Wick / Touch' },
    ], {}, 'Exit Evaluation');
    addParam('trigger_candle_exit_timeframe', 'text', 'default', [
      { value: 'default', label: 'Default (Trigger TF)' },
      { value: '1m', label: '1m' },
      { value: '3m', label: '3m' },
      { value: '5m', label: '5m' },
      { value: '15m', label: '15m' },
      { value: '30m', label: '30m' },
      { value: '1h', label: '1h (Hourly)' },
      { value: '2h', label: '2h' },
      { value: '4h', label: '4h' },
    ], {}, 'Exit Timeframe');
    addParam('trigger_candle_exit_buffer_pct', 'number', 0, null, { min: 0, max: 5, step: 0.05 }, 'Exit Buffer %');
  }

  if (baseType === 'efficiency_ratio') {
    addParam('er_period', 'number', 10, null, { min: 2, max: 100, step: 1 }, 'ER Period');
    addParam('er_min_threshold', 'number', 0.35, null, { min: 0.05, max: 0.95, step: 0.05 }, 'Min ER Threshold');
    addParam('er_directional', 'boolean', true, null, {}, 'Match Side Direction');
    addParam('er_mode', 'text', 'completed', [
      { value: 'completed', label: 'Completed Candle' },
      { value: 'live', label: 'Live Forming Candle' },
    ], {}, 'Evaluation Mode');
  }

  if (baseType === 'noise_band') {
    addParam('noise_band_anchor', 'text', 'day_open', [
      { value: 'day_open', label: 'UTC Day Open' },
      { value: 'rolling_open', label: 'Rolling Open (N Bars Ago)' },
      { value: 'prev_close', label: 'Previous Candle Close' },
    ], {}, 'Band Anchor');
    addParam('noise_band_lookback', 'number', 14, null, { min: 3, max: 100, step: 1 }, 'Noise Lookback');
    addParam('noise_band_multiplier', 'number', 1.0, null, { min: 0.2, max: 5.0, step: 0.1 }, 'Band Multiplier');
    addParam('noise_band_vol_method', 'text', 'avg_abs_move', [
      { value: 'avg_abs_move', label: 'Avg Abs Move (Noise Area)' },
      { value: 'atr', label: 'ATR Envelope' },
    ], {}, 'Volatility Method');
    addParam('noise_band_mode', 'text', 'close_break', [
      { value: 'close_break', label: 'Closed Candle Break' },
      { value: 'closed_candle_confirm', label: 'Closed + Live Confirmed' },
      { value: 'live_break', label: 'Live Price Break' },
    ], {}, 'Breakout Mode');
    addParam('noise_band_max_expansion_pct', 'number', 0, null, { min: 0, max: 500, step: 5 }, 'Max Over-Ext Cap (% Band)');
  }

  if (baseType === 'momentum_pullback') {
    addParam('mp_impulse_lookback', 'number', 20, null, { min: 5, max: 100, step: 1 }, 'Impulse Breakout Bars');
    addParam('mp_ema_period', 'number', 20, null, { min: 5, max: 100, step: 1 }, 'Pullback EMA Period');
    addParam('mp_pullback_min_bars', 'number', 2, null, { min: 1, max: 15, step: 1 }, 'Min Pullback Bars');
    addParam('mp_pullback_max_bars', 'number', 8, null, { min: 2, max: 25, step: 1 }, 'Max Pullback Bars');
    addParam('mp_require_vol_contraction', 'boolean', true, null, {}, 'Declining Pullback Vol');
    addParam('mp_require_trigger_vol_expansion', 'boolean', true, null, {}, 'Expanding Trigger Vol');
    addParam('mp_max_ema_atr_dist', 'number', 2.0, null, { min: 0, max: 10, step: 0.1 }, 'Max Dist From EMA (ATR)');
    addParam('mp_atr_period', 'number', 14, null, { min: 5, max: 50, step: 1 }, 'ATR Period');
  }

  if (baseType === 'adx') {
    addParam('adx_period', 'number', 14, null, { min: 2, max: 100, step: 1 }, 'ADX Period');
    addParam('adx_min_threshold', 'number', 23, null, { min: 5, max: 80, step: 1 }, 'Min ADX Threshold');
    addParam('adx_directional', 'boolean', false, null, {}, 'Require +DI/-DI Alignment');
    addParam('adx_mode', 'text', 'completed', [
      { value: 'completed', label: 'Completed Candle' },
      { value: 'live', label: 'Live Forming Candle' },
    ], {}, 'Evaluation Mode');
  }

  if (baseType === 'choppiness') {
    addParam('chop_period', 'number', 14, null, { min: 2, max: 100, step: 1 }, 'Choppiness Period');
    addParam('chop_max_threshold', 'number', 45, null, { min: 10, max: 90, step: 1 }, 'Max Choppiness (<= Passes)');
    addParam('chop_mode', 'text', 'completed', [
      { value: 'completed', label: 'Completed Candle' },
      { value: 'live', label: 'Live Forming Candle' },
    ], {}, 'Evaluation Mode');
  }

  if (baseType === 'ema_slope') {
    addParam('ema_slope_period', 'number', 50, null, { min: 2, max: 300, step: 1 }, 'EMA Period');
    addParam('ema_slope_lookback', 'number', 3, null, { min: 1, max: 50, step: 1 }, 'Slope Lookback (Bars)');
    addParam('ema_slope_min_pct', 'number', 0.05, null, { min: 0, max: 10, step: 0.01 }, 'Min Slope (%)');
    addParam('ema_slope_mode', 'text', 'completed', [
      { value: 'completed', label: 'Completed Candle' },
      { value: 'live', label: 'Live Forming Candle' },
    ], {}, 'Evaluation Mode');
  }

  if (baseType === 'atr_percentile') {
    addParam('atr_pct_period', 'number', 14, null, { min: 2, max: 100, step: 1 }, 'ATR Period');
    addParam('atr_pct_lookback', 'number', 100, null, { min: 10, max: 500, step: 5 }, 'Percentile Window (Bars)');
    addParam('atr_pct_min', 'number', 30, null, { min: 0, max: 99, step: 1 }, 'Min Percentile (0–99)');
    addParam('atr_pct_max', 'number', 90, null, { min: 1, max: 100, step: 1 }, 'Max Percentile (1–100)');
    addParam('atr_pct_mode', 'text', 'completed', [
      { value: 'completed', label: 'Completed Candle' },
      { value: 'live', label: 'Live Forming Candle' },
    ], {}, 'Evaluation Mode');
  }

  if (baseType === 'relative_volume') {
    addParam('rvol_period', 'number', 20, null, { min: 2, max: 200, step: 1 }, 'Avg Volume Period');
    addParam('rvol_min_multiplier', 'number', 1.3, null, { min: 0.2, max: 10, step: 0.1 }, 'Min RVOL Multiplier (x)');
    addParam('rvol_mode', 'text', 'completed', [
      { value: 'completed', label: 'Completed Candle' },
      { value: 'live', label: 'Live Forming Candle' },
    ], {}, 'Evaluation Mode');
  }

  if (baseType === 'vwap_filter') {
    addParam('vwap_anchor', 'text', 'utc_day', [
      { value: 'utc_day', label: 'UTC Session Day' },
      { value: 'rolling', label: 'Rolling Window' },
    ], {}, 'VWAP Anchor');
    addParam('vwap_rolling_period', 'number', 50, null, { min: 5, max: 500, step: 5 }, 'Rolling Bars (if Rolling)');
    addParam('vwap_mode', 'text', 'trend_side', [
      { value: 'trend_side', label: 'Trend Side (Close vs VWAP)' },
      { value: 'band_pullback', label: 'Pullback Band (Near VWAP)' },
      { value: 'reclaim', label: 'Fresh VWAP Reclaim Cross' },
    ], {}, 'Filter Mode');
    addParam('vwap_max_dist_pct', 'number', 1.5, null, { min: 0, max: 20, step: 0.1 }, 'Max Distance % (0=Off)');
    addParam('vwap_eval_mode', 'text', 'completed', [
      { value: 'completed', label: 'Completed Candle' },
      { value: 'live', label: 'Live Forming Candle' },
    ], {}, 'Evaluation Mode');
  }

  if (baseType === 'bnf_deviation') {
    addParam('bnf_ma_period', 'number', 25, null, { min: 5, max: 200, step: 1 }, 'MA Period (25 JP / 20 US)');
    addParam('bnf_deviation_threshold', 'number', 20, null, { min: 2, max: 80, step: 1 }, 'Base Deviation %');
    addParam('bnf_market_regime', 'text', 'bull', [
      { value: 'bull', label: 'Bull Market (+0% -> -20%)' },
      { value: 'neutral', label: 'Neutral (+5% -> -25%)' },
      { value: 'bear', label: 'Bear Market (+10% -> -30%)' },
      { value: 'panic', label: 'Deep Panic (+15% -> -35%)' },
    ], {}, 'Market Sentiment');
    addParam('bnf_volatility_tier', 'text', 'mega_cap', [
      { value: 'mega_cap', label: 'Mega-Cap / BTC (+0%)' },
      { value: 'standard', label: 'Standard Equity/Alt (+3%)' },
      { value: 'high_vol', label: 'High-Vol Biotech/Crypto (+10%)' },
    ], {}, 'Volatility Tier');
    addParam('bnf_use_regime_adjust', 'boolean', true, null, {}, 'Apply Regime/Vol Adjustments');
    addParam('bnf_min_rvol', 'number', 1.5, null, { min: 0.5, max: 10, step: 0.1 }, 'Min Volume Spike (RVOL x)');
    addParam('bnf_min_wick_pct', 'number', 35, null, { min: 5, max: 90, step: 5 }, 'Min Lower Wick %');
    addParam('bnf_steady_body_max_pct', 'number', 35, null, { min: 5, max: 80, step: 5 }, 'Steady Absorption Max Body %');
    addParam('bnf_sl_buffer_pct', 'number', 0.5, null, { min: 0, max: 5, step: 0.1 }, 'SL Buffer Below Wick %');
    addParam('bnf_exit_target_dev_pct', 'number', 0, null, { min: -10, max: 5, step: 0.5 }, 'Target Deviation % (0=MA)');
    addParam('bnf_eval_mode', 'text', 'completed', [
      { value: 'completed', label: 'Close of Signal Day' },
      { value: 'live', label: 'Live Forming Candle' },
    ], {}, 'Confirmation Mode');
  }

  if (baseType === 'bnf_ma_exit') {
    addParam('bnf_ma_period', 'number', 25, null, { min: 5, max: 200, step: 1 }, 'MA Period (25 JP / 20 US)');
    addParam('bnf_exit_target_dev_pct', 'number', -1.0, null, { min: -15, max: 10, step: 0.5 }, 'Exit Deviation %');
    addParam('bnf_early_stall_band_pct', 'number', 3.5, null, { min: 0.5, max: 15, step: 0.5 }, 'Early Stall Band %');
    addParam('bnf_eval_mode', 'text', 'completed', [
      { value: 'completed', label: 'Completed Candle' },
      { value: 'live', label: 'Live Forming Candle' },
    ], {}, 'Evaluation Mode');
  }

  if (baseType === 'ma_compression') {
    addParam('ma_comp_type', 'text', 'ema', [
      { value: 'ema', label: 'EMA (Faster, responsive)' },
      { value: 'sma', label: 'SMA (Smoother, fewer fakeouts)' },
    ], {}, 'MA Type');
    addParam('ma_comp_fast', 'number', 20, null, { min: 3, max: 200, step: 1 }, 'Fast MA Period');
    addParam('ma_comp_slow', 'number', 50, null, { min: 5, max: 400, step: 1 }, 'Slow MA Period');
    addParam('ma_comp_box_bars', 'number', 10, null, { min: 3, max: 60, step: 1 }, 'Compression Box Bars');
    addParam('ma_comp_max_spread_pct', 'number', 2.0, null, { min: 0.1, max: 20, step: 0.1 }, 'Max MA Spread %');
    addParam('ma_comp_max_slope_pct', 'number', 1.5, null, { min: 0, max: 15, step: 0.1 }, 'Max Slow MA Slope % (0=Off)');
    addParam('ma_comp_max_prior_vol_ratio', 'number', 0.95, null, { min: 0, max: 3, step: 0.05 }, 'Max Prior Vol Ratio (0=Off)');
    addParam('ma_comp_min_rvol', 'number', 1.4, null, { min: 0, max: 10, step: 0.1 }, 'Min Breakout RVOL (0=Off)');
    addParam('ma_comp_exit_buffer_pct', 'number', 0.25, null, { min: 0, max: 5, step: 0.05 }, 'Exit Trail Buffer %');
    addParam('ma_comp_sl_buffer_pct', 'number', 0.3, null, { min: 0, max: 5, step: 0.05 }, 'Structural SL Buffer %');
    addParam('ma_comp_eval_mode', 'text', 'completed', [
      { value: 'completed', label: 'Completed Candle' },
      { value: 'live', label: 'Live Forming Candle' },
    ], {}, 'Evaluation Mode');
  }

  return schema;
};

export const TOOLTIPS = {
  ma_period: "The period of the simple moving average.",
  ema_period: "Global fallback period used if specific Entry/Exit EMA is not set.",
  engulfing_mode: "Body: Open/Close must engulf. Range: High/Low must engulf. Strict: Both must engulf. Close > H/L (Closed) waits for a closed confirmation candle. Partial Range/Body (Soft modes) evaluate off the live candle, which trades whipsaw protection for earlier execution.",
  engulfing_timing: "Is Opportunity: Signal fires on the momentum candle itself. After Opportunity: Signal must fire on the NEXT candle after momentum.",
  engulfing_lookback: "Maximum search window: Number of previous candles to scan for a reversal streak.",
  engulfing_streak: "Required streak: Number of consecutive reversal candles to find within the window.",
  engulfing_sequential: "If enabled, the reversal streak MUST be immediately adjacent to the signal candle. If disabled, finds the NEAREST streak within the window.",
  engulfing_require_opposite: "When enabled (classic reversal engulfing), prior streak candle(s) must be opposite-colored (bearish for LONG, bullish for SHORT). Disable for normal continuation engulfing where prior candle(s) may be any direction.",
  engulfing_volume_confirm: "When enabled, the engulfing candle MUST have higher volume than the engulfed candle.",
  engulfing_max_expansion_pct: "Maximum allowed expansion percentage beyond the lookback extreme/boundary (0 = disabled). If signal candle close extends beyond this cap %, entry is rejected to prevent overextended/late entries.",
  ema_dual_macd_filter: "When enabled, requires MACD histogram to be Red (bearish) when fast EMA crosses below slow EMA for SHORT, or Green (bullish) when fast EMA crosses above slow EMA for LONG.",
  macd_fast: "The fast EMA period for MACD line calculation.",
  macd_slow: "The slow EMA period for MACD line calculation.",
  macd_signal: "The signal line EMA period.",
  macd_strict_expansion: "When enabled, consecutive MACD histogram bars must strictly increase (bullish) or decrease (bearish) in magnitude.",
  macd_impulse_max_entry_candle: "Limits MACD Impulse entry to the first histogram color-change candle, or allows the first and second candles. Later same-color bars are rejected as late entries.",
  macd_impulse_second_candle_engulf: "Waits for the 2nd MACD color-change candle to engulf candle #1 before entering — candle #1 does not need to be in the opposite direction. Choose Body (O/C), Full Range (H/L), or Close beyond 1st candle's High/Low.",
  macd_impulse_first_candle_engulf_opposite: "When 2nd Candle Engulf is enabled, allows candle #1 to enter immediately if it engulfs the preceding opposite-direction candle (bearish for LONG, bullish for SHORT) using the selected engulf mode; otherwise waits for candle #2 to engulf candle #1.",
  macd_impulse_first_candle_engulf_any: "When 2nd Candle Engulf is enabled, allows candle #1 to enter immediately if it engulfs the immediately preceding candle regardless of prior candle direction (normal/continuation engulfing); otherwise waits for candle #2 to engulf candle #1.",
  macd_impulse_max_pullbacks: "Caps how many MACD troughs or histogram pullbacks may occur after the latest aligned EMA Dual crossover before entry (0 = disabled, 1 = 1st pullback only, 2 = up to 2nd). Anchors automatically to your enabled EMA Dual timeframe.",
  macd_impulse_pullback_mode: "Zero-Line Troughs counts each separate opposite-color histogram wave (Red for LONG, Green for SHORT). Histogram Slope Pullbacks counts each histogram contraction wave even without crossing zero.",
  macd_pbc_trend_ema: "The EMA period used as the trend filter. Price must be above this for long entries, and below for short entries.",
  macd_pbc_lookback: "The number of previous candles scanned to find a valid histogram contraction pullback.",
  macd_pbc_max_continuation: "Maximum allowed continuation candle index after MACD histogram slope reversal (e.g. 1 limits entry strictly to the 1st candle of continuation, 2 allows 1st or 2nd candle).",
  macd_pbc_max_pullbacks: "Caps how many MACD histogram pullbacks or troughs may occur after the latest aligned EMA Dual crossover before entry (0 = disabled, 1 = 1st pullback only, 2 = up to 2nd).",
  macd_pbc_pullback_mode: "Histogram Slope Pullbacks counts each histogram contraction wave even without crossing zero. Zero-Line Troughs counts only opposite-color histogram waves across zero.",
  macd_divergence_max_pullbacks: "Caps how many MACD troughs or histogram pullbacks may occur after the latest aligned EMA Dual crossover before entry (0 = disabled).",
  macd_divergence_pullback_mode: "Choose whether to count opposite-color Zero-Line Troughs or any Histogram Slope Pullback contraction waves since the EMA Dual crossover.",
  macd_convergence_max_pullbacks: "Caps how many MACD troughs or histogram pullbacks may occur after the latest aligned EMA Dual crossover before entry (0 = disabled).",
  macd_convergence_pullback_mode: "Choose whether to count opposite-color Zero-Line Troughs or any Histogram Slope Pullback contraction waves since the EMA Dual crossover.",
  ema_dual_max_pullbacks: "Caps how many MACD troughs or histogram pullbacks may occur after this EMA Dual crossover before entry (0 = disabled, 1 = 1st pullback only).",
  ema_dual_pullback_mode: "Choose whether to count opposite-color Zero-Line Troughs or any Histogram Slope Pullback contraction waves since this EMA Dual crossover.",
  ema_dual_close_max_pullbacks: "Caps how many MACD troughs or histogram pullbacks may occur after this closed-candle EMA Dual crossover before entry (0 = disabled, 1 = 1st pullback only).",
  ema_dual_close_pullback_mode: "Choose whether to count opposite-color Zero-Line Troughs or any Histogram Slope Pullback contraction waves since this EMA Dual Close crossover.",
  ema_dual_cross_max_pullbacks: "Caps how many MACD troughs or histogram pullbacks may occur after this EMA Dual crossover (0 = disabled).",
  ema_dual_cross_pullback_mode: "Choose whether to count opposite-color Zero-Line Troughs or any Histogram Slope Pullback contraction waves since this EMA Dual crossover.",
  supertrend_period: "The ATR lookback period for calculating band offsets.",
  supertrend_multiplier: "The multiplier value applied to the ATR.",
  supertrend_mode: "Trend State: Signal fires while trend matches side. Crossover Trigger: Signal fires only on the crossover candle.",
  htf_breakout_ref_timeframe: "The higher timeframe used to identify key price extremes (e.g. 1d for Previous Day High/Low).",
  htf_breakout_trigger_timeframe: "The lower timeframe evaluated for the breakout (e.g. 1h candle close).",
  htf_breakout_mode: "Close > Extreme: Fires when trigger candle close breaches the level. Confirmed Closed Candle: Strictly waits for the completed candle close. Live Wick: Triggers as soon as price wicks past.",
  htf_breakout_reference_level: "High/Low uses candle wicks. Body uses max/min of Open and Close. Close Only uses previous candle close.",
  htf_breakout_lookback: "Number of completed higher-timeframe candles to scan (1 = previous 1 day/bar; >1 scans the highest high/lowest low of past N bars).",
  htf_breakout_buffer_pct: "Required percentage above/below the HTF level before a breakout is confirmed, filtering false wicks.",
  htf_breakout_max_expansion_pct: "Maximum allowed price expansion beyond the breakout level expressed as a percentage of the HTF reference candle range (e.g. 10 = 10% of a 6% reference candle range, allowing +0.6% expansion). Entry is rejected if price expands further (0 = disabled).",
  trigger_candle_exit_n: "Number of candles adjacent to the trigger candle to include when computing the exit boundary. 0 uses only the trigger candle; N > 0 uses the lowest low (long) or highest high (short) within the ±N window.",
  trigger_candle_exit_offset_mode: "Window direction around trigger candle: Prev & Next (both sides), Previous Only (candles prior to entry), or Next Only (candles after entry).",
  trigger_candle_exit_mode: "Candle Close requires the bar to close beyond the level. Wick / Touch fires immediately upon touching or wicking past the boundary.",
  trigger_candle_exit_timeframe: "Timeframe used to monitor the trigger candle exit boundary (default uses the entry trigger timeframe, e.g. 1h).",
  trigger_candle_exit_buffer_pct: "Additional safety buffer percentage beyond the boundary before triggering exit.",
  er_period: "Lookback bars for Kaufman Efficiency Ratio: |Close - Close[N]| / Sum(|ΔClose|). Lower periods react faster; 10–14 is balanced.",
  er_min_threshold: "Minimum Efficiency Ratio (0.05–0.95) required to confirm a clean trend and block choppy sideways noise (0.30–0.40 recommended).",
  er_directional: "When enabled, net displacement over the ER lookback must match the trade side (up for LONG, down for SHORT). Disable for a pure direction-agnostic chop filter.",
  er_mode: "Completed Candle evaluates on the last closed bar to prevent mid-bar whipsaws; Live Forming Candle updates intra-bar.",
  noise_band_anchor: "Reference anchor price for the upper/lower noise envelope: UTC Day Open (intraday breakout), Rolling Open (N bars ago), or Previous Close.",
  noise_band_lookback: "Number of completed candles used to measure typical background volatility noise width.",
  noise_band_multiplier: "Scales the noise envelope half-width (1.0 = 1x average noise; higher values demand stronger breakouts).",
  noise_band_vol_method: "Avg Abs Move blends candle body and range noise (Zarattini style); ATR Envelope uses Average True Range.",
  noise_band_mode: "Closed Candle Break requires a closed bar beyond the band; Closed + Live Confirmed requires live price to stay beyond; Live Price Break triggers intra-bar.",
  noise_band_max_expansion_pct: "Optional anti-chase cap expressed as % of half-band width beyond the breakout edge (0 = disabled). Rejects parabolic late entries.",
  mp_impulse_lookback: "Number of prior candles whose high (LONG) or low (SHORT) must be broken by the initial momentum impulse candle (default 20).",
  mp_ema_period: "Pullback mean-reversion EMA target (default EMA 20). Price must pull back toward this EMA before continuation.",
  mp_pullback_min_bars: "Minimum number of pullback candles required between the impulse bar and continuation trigger (default 2).",
  mp_pullback_max_bars: "Maximum pullback duration in candles before the impulse setup expires (default 8).",
  mp_require_vol_contraction: "Requires average volume during the pullback to be lower than the impulse candle's volume.",
  mp_require_trigger_vol_expansion: "Requires the continuation breakout candle's volume to exceed the pullback average volume.",
  mp_max_ema_atr_dist: "Rejects over-extended entries further than N × ATR from the pullback EMA (0 = disabled; 2.0 ATR recommended).",
  mp_atr_period: "Wilder ATR period used for EMA proximity and over-extension checks (default 14).",
  vwap_anchor: "UTC Session Day resets VWAP at 00:00 UTC (standard crypto institutional benchmark). Rolling Window computes a trailing N-bar volume-weighted average.",
  vwap_rolling_period: "Number of trailing candles used when VWAP Anchor is set to Rolling Window (default 50).",
  vwap_mode: "Trend Side requires Close > VWAP for LONG (Close < VWAP for SHORT). Pullback Band also caps max extension away from VWAP. Reclaim fires on a fresh cross back across VWAP.",
  vwap_max_dist_pct: "Maximum allowed % distance away from VWAP (0 = disabled). Blocks chasing moves already over-extended far from fair value.",
  vwap_eval_mode: "Completed Candle evaluates on the latest closed bar to avoid intrabar flicker; Live Forming Candle checks real-time price.",
  adx_period: "Wilder smoothing period for ADX trend strength (default 14). Pair with 15m timeframe for anti-chop.",
  adx_min_threshold: "Minimum ADX value required to confirm an active trend (e.g. 23 blocks weak/ranging markets).",
  adx_directional: "When enabled, also requires +DI > -DI for LONG or -DI > +DI for SHORT.",
  adx_mode: "Completed Candle prevents intrabar whipsaws; Live Forming Candle updates mid-bar.",
  chop_period: "Lookback bars for the Choppiness Index (default 14). Lower values indicate directional trends.",
  chop_max_threshold: "Maximum allowed Choppiness Index (0–100). Values <= threshold pass (<=45 trending, >=61.8 choppy).",
  chop_mode: "Completed Candle evaluates on last closed bar; Live Forming Candle updates mid-bar.",
  ema_slope_period: "EMA period whose slope direction is measured (e.g. EMA 50 on 15m).",
  ema_slope_lookback: "Number of bars over which EMA change % is calculated (default 3).",
  ema_slope_min_pct: "Minimum absolute EMA % change required to confirm a sloped trend rather than a flat EMA.",
  ema_slope_mode: "Completed Candle evaluates on last closed bar; Live Forming Candle updates mid-bar.",
  atr_pct_period: "Wilder ATR period for volatility measurement (default 14).",
  atr_pct_lookback: "Number of historical ATR values used to rank the current volatility percentile (default 100).",
  atr_pct_min: "Lower percentile floor (e.g. 30 filters out dead/illiquid low-volatility drift).",
  atr_pct_max: "Upper percentile ceiling (e.g. 90 filters out extreme liquidation spikes).",
  atr_pct_mode: "Completed Candle evaluates on last closed bar; Live Forming Candle updates mid-bar.",
  rvol_period: "Lookback bars for baseline average volume (default 20).",
  rvol_min_multiplier: "Minimum volume multiple relative to average required at entry (e.g. 1.3x).",
  rvol_mode: "Completed Candle evaluates on last closed bar; Live Forming Candle updates mid-bar.",
  bnf_ma_period: "BNF anchor moving average period (25 for Japan/daily swing, 20 equivalent for US markets).",
  bnf_deviation_threshold: "Base negative deviation threshold % below the MA before regime/volatility adjustments (default 20%).",
  bnf_market_regime: "Market sentiment adjustment: Bull (-20%), Neutral (-25%), Bear (-30%), Deep Panic (-35%).",
  bnf_volatility_tier: "Asset volatility adjustment: Mega-Cap (+0%), Standard (+3%), High-Vol biotech/crypto (+10%).",
  bnf_use_regime_adjust: "When enabled, adds sentiment and volatility depth buffers automatically to the base threshold.",
  bnf_min_rvol: "Minimum volume spike multiple vs average baseline confirming buyer absorption of panic selling.",
  bnf_min_wick_pct: "Minimum lower wick length as % of total candle range to confirm intraday reversal rejection.",
  bnf_steady_body_max_pct: "Maximum candle body % of range for the steady-price absorption alternative when volume rises.",
  bnf_sl_buffer_pct: "Safety buffer % placed below the signal candle's lower wick tip for strict stop-loss invalidation.",
  bnf_exit_target_dev_pct: "Target deviation % from the MA where mean-reversion profits are harvested (0% = exact MA touch).",
  bnf_early_stall_band_pct: "Distance % from the MA inside which stalling momentum triggers an early profit-taking exit.",
  bnf_eval_mode: "Close of Signal Day avoids intrabar wicks being erased before the session closes.",
  ma_comp_type: "Choose EMA (reacts faster for LTF entries) or SMA (smoother, matches the classic 20/50 1D BTC squeeze and resists wick shakeouts).",
  ma_comp_fast: "Fast moving average period for both compression measurement and trend-runner exit trailing (default 20).",
  ma_comp_slow: "Slow moving average period for ribbon convergence check (default 50).",
  ma_comp_box_bars: "Number of prior bars forming the tight consolidation box before the breakout bar.",
  ma_comp_max_spread_pct: "Maximum % gap allowed between fast and slow MA inside the coil (lower = tighter squeeze).",
  ma_comp_max_slope_pct: "Maximum % slope of the slow MA confirming a flat base instead of a steep waterfall (0 = disabled).",
  ma_comp_max_prior_vol_ratio: "Requires average box volume relative to baseline to be at or below this ratio (dry volume before break; 0 = disabled).",
  ma_comp_min_rvol: "Minimum breakout candle volume relative to compression box average confirming real participation (0 = disabled).",
  ma_comp_exit_buffer_pct: "Buffer % beyond the fast MA before the HTF runner exit triggers, helping avoid single-wick shakeouts.",
  ma_comp_sl_buffer_pct: "Buffer % below/above the breakout candle or box low/high for the suggested structural stop.",
  ma_comp_eval_mode: "Completed candle close prevents mid-bar fakeouts from firing.",
};

export const computePresetDiff = (current, saved) => {
  const diffs = [];

  if ((current.scan_interval || '1m') !== (saved.scan_interval || '1m')) {
    diffs.push({ label: 'Timeframe', old: saved.scan_interval || '1m', new: current.scan_interval || '1m' });
  }

  if ((current.entry_side || 'both') !== (saved.entry_side || 'both')) {
    diffs.push({ label: 'Side', old: (saved.entry_side || 'both').toUpperCase(), new: (current.entry_side || 'both').toUpperCase() });
  }

  // Risk per trade
  const rCurr = current.risk_pct_per_trade;
  const rSaved = saved.risk_pct_per_trade;
  if (rCurr !== rSaved) diffs.push({ label: 'Risk per trade', old: `${rSaved}%`, new: `${rCurr}%` });

  // Stop loss (type-aware: pct vs lookback_low/high vs streak_extreme vs supertrend)
  const slCurrDesc = formatStopLossDescriptor(current);
  const slSavedDesc = formatStopLossDescriptor(saved);
  if (slCurrDesc.fullText !== slSavedDesc.fullText) {
    diffs.push({ label: 'Stop loss', old: slSavedDesc.fullText, new: slCurrDesc.fullText });
  }

  // Trailing stop (matches canonical SessionConfig fields)
  const formatTrail = (c) => {
    const enabled = c.trailing_stop_enabled === true || c.sl_type === 'trailing';
    if (!enabled) return 'off';
    return c.trailing_stop_type === 'rr'
      ? `${c.trailing_stop_rr ?? 1.0}R`
      : `${c.trailing_stop_distance_pct ?? 1.0}%`;
  };
  const tCurr = formatTrail(current);
  const tSaved = formatTrail(saved);
  if (tCurr !== tSaved) diffs.push({ label: 'Trailing stop', old: tSaved, new: tCurr });

  // Take profit / exit strategy (type-aware: fixed vs exp_rr_seq vs exp_rr_seq_switch)
  const tpCurrDesc = formatTakeProfitDescriptor(current);
  const tpSavedDesc = formatTakeProfitDescriptor(saved);
  if (tpCurrDesc.fullText !== tpSavedDesc.fullText) {
    diffs.push({ label: 'Profit / Exit', old: tpSavedDesc.fullText, new: tpCurrDesc.fullText });
  }

  return diffs;
};

export const buildUniquePresetName = (baseName, existingNamesIterable, maxLen = 50, suffixStyle = 'version') => {
  const lowerSet = new Set(
    Array.from(existingNamesIterable || [])
      .map(n => (typeof n === 'string' ? n : n?.name))
      .map(n => String(n || '').trim().toLowerCase())
      .filter(Boolean)
  );
  const cleanInitial = sanitizeStrategyLabel(baseName || 'Strategy', maxLen).trim() || 'Strategy';
  if (!lowerSet.has(cleanInitial.toLowerCase())) return cleanInitial;

  const stripped = cleanInitial
    .replace(/\s+v\d+$/i, '')
    .replace(/\s+\((?:Copy|Imported)(?:\s+\d+)?\)$/i, '')
    .trim() || 'Strategy';

  let counter = suffixStyle === 'version' ? 2 : 1;
  while (counter < 1000) {
    const suffix = suffixStyle === 'copy'
      ? (counter === 1 ? ' (Copy)' : ` (Copy ${counter})`)
      : suffixStyle === 'imported'
        ? (counter === 1 ? ' (Imported)' : ` (Imported ${counter})`)
        : ` v${counter}`;
    const headMax = Math.max(4, maxLen - suffix.length);
    const candidate = `${sanitizeStrategyLabel(stripped, headMax).trim()}${suffix}`;
    if (!lowerSet.has(candidate.toLowerCase())) {
      return candidate;
    }
    counter += 1;
  }
  return sanitizeStrategyLabel(`${stripped} ${Date.now() % 10000}`, maxLen).trim();
};

export const flattenConfig = (config) => {
  if (!config) return {};
  try {
    const params = typeof config.signal_params === 'string' ? JSON.parse(config.signal_params || '{}') : config.signal_params || {};
    const weights = config.scanner_weights || { momentum: 0.5, volatility: 0.3, trend: 0.2 };
    const isAlreadyFlattened = config.__flattened === true || (
      config.scanner_weights_momentum !== undefined &&
      config.scanner_weights_volatility !== undefined &&
      config.scanner_weights_trend !== undefined
    );

    const flattened = {
      ...config,
      __flattened: true,
      trading_mode: config.trading_mode || (config.paper_mode ? 'paper' : 'live'),
      discovery_mode: config.discovery_mode || 'volume',
      scanner_weights_momentum: isAlreadyFlattened
        ? (Number.isFinite(Number(config.scanner_weights_momentum)) ? Number(config.scanner_weights_momentum) : 50)
        : ((weights.momentum ?? 0.5) * 100),
      scanner_weights_volatility: isAlreadyFlattened
        ? (Number.isFinite(Number(config.scanner_weights_volatility)) ? Number(config.scanner_weights_volatility) : 30)
        : ((weights.volatility ?? 0.3) * 100),
      scanner_weights_trend: isAlreadyFlattened
        ? (Number.isFinite(Number(config.scanner_weights_trend)) ? Number(config.scanner_weights_trend) : 20)
        : ((weights.trend ?? 0.2) * 100),
      live_rr_sequence: Array.isArray(config.live_rr_sequence) ? config.live_rr_sequence : [1.0, 2.0, 4.0],
      exit_rr_sequence: Array.isArray(config.exit_rr_sequence) ? config.exit_rr_sequence : [0.0, 1.0, 2.0],
      trailing_guard_buffer_pct: config.trailing_guard_buffer_pct !== undefined ? config.trailing_guard_buffer_pct : CONFIG_LIMITS.TRAILING_GUARD_DEFAULT,
      slippage_warning_threshold: isAlreadyFlattened
        ? (config.slippage_warning_threshold !== undefined ? Number(config.slippage_warning_threshold) : (CONFIG_LIMITS.SLIPPAGE_THRESHOLD_DEFAULT * 100 || 0.1))
        : (config.slippage_warning_threshold !== undefined ? config.slippage_warning_threshold * 100 : (CONFIG_LIMITS.SLIPPAGE_THRESHOLD_DEFAULT * 100 || 0.1)),
      max_fee_drag_pct: config.max_fee_drag_pct !== undefined && config.max_fee_drag_pct !== null && config.max_fee_drag_pct !== ''
        ? Number(config.max_fee_drag_pct)
        : 5,
      leverage: config.leverage !== undefined ? Number(config.leverage) : CONFIG_LIMITS.LEVERAGE_DEFAULT,
      slippage_abort_threshold: config.slippage_abort_threshold !== undefined ? Number(config.slippage_abort_threshold) : (CONFIG_LIMITS.SLIPPAGE_ABORT_DEFAULT || 0.05),
      hibernation_mode: config.hibernation_mode || 'adaptive',
      hibernation_grace_period_sec: config.hibernation_grace_period_sec !== undefined && config.hibernation_grace_period_sec !== null && config.hibernation_grace_period_sec !== '' ? Number(config.hibernation_grace_period_sec) : 30,
      sl_out_of_bounds_action: config.sl_out_of_bounds_action !== undefined ? config.sl_out_of_bounds_action : 'clamp',
      trailing_stop_enabled: !!config.trailing_stop_enabled,
      trailing_stop_type: config.trailing_stop_type || 'pct',
      trailing_execution_mode: config.trailing_execution_mode || 'local',
      trailing_stop_distance_pct: config.trailing_stop_distance_pct ?? 1.0,
      trailing_stop_rr: config.trailing_stop_rr !== undefined ? Number(config.trailing_stop_rr) : 1.0,
      trailing_activation_rr: config.trailing_activation_rr !== undefined ? Number(config.trailing_activation_rr) : 0.0,
      knife_trailing_enabled: config.knife_trailing_enabled !== false,
      knife_trailing_distance_pct: config.knife_trailing_distance_pct !== undefined ? config.knife_trailing_distance_pct : 0.5,
      knife_auto_ratchet_be_rr: config.knife_auto_ratchet_be_rr !== undefined ? config.knife_auto_ratchet_be_rr : 0.5,
      knife_auto_ratchet_lock_rr: config.knife_auto_ratchet_lock_rr !== undefined ? config.knife_auto_ratchet_lock_rr : 1.0,
      anti_whipsaw_allow_knife: !!config.anti_whipsaw_allow_knife,
      anti_whipsaw_per_strategy: config.anti_whipsaw_per_strategy !== undefined ? !!config.anti_whipsaw_per_strategy : true,
      allow_knife_when_gated: !!config.allow_knife_when_gated,
      anti_whipsaw_candle_delay: config.anti_whipsaw_candle_delay !== undefined ? config.anti_whipsaw_candle_delay : 1,
      anti_whipsaw_tf_delay_min: config.anti_whipsaw_tf_delay_min !== undefined ? config.anti_whipsaw_tf_delay_min : 0,
      anti_whipsaw_max_tf: config.anti_whipsaw_max_tf || '4h',
      anti_whipsaw_timeframes: Array.isArray(config.anti_whipsaw_timeframes)
        ? config.anti_whipsaw_timeframes
        : (typeof config.anti_whipsaw_timeframes === 'string' && config.anti_whipsaw_timeframes
            ? config.anti_whipsaw_timeframes.split(',').map(s => s.trim()).filter(Boolean)
            : []),
      release_risk_on_est_pnl_be: !!config.release_risk_on_est_pnl_be,
      release_risk_est_pnl_mode: config.release_risk_est_pnl_mode === 'rr' ? 'rr' : 'usdt',
      release_risk_est_pnl_min_usdt: config.release_risk_est_pnl_min_usdt !== undefined && config.release_risk_est_pnl_min_usdt !== null && config.release_risk_est_pnl_min_usdt !== '' ? Number(config.release_risk_est_pnl_min_usdt) : 0,
      release_risk_est_pnl_min_rr: config.release_risk_est_pnl_min_rr !== undefined && config.release_risk_est_pnl_min_rr !== null && config.release_risk_est_pnl_min_rr !== '' ? Number(config.release_risk_est_pnl_min_rr) : 0,
      smart_watchlist_enabled: !!config.smart_watchlist_enabled,
      smart_watchlist_sensitivity: config.smart_watchlist_sensitivity ?? 0.7,
      scanner_signal_depth: config.scanner_signal_depth ?? 10,
      auto_scale_min_notional: config.auto_scale_min_notional !== undefined ? config.auto_scale_min_notional : true,
      auto_scale_max_overshoot: config.auto_scale_max_overshoot !== undefined ? config.auto_scale_max_overshoot : 3.0,
      risk_hardening_enabled: !!config.risk_hardening_enabled,
      max_single_trade_risk_pct: config.max_single_trade_risk_pct !== undefined ? config.max_single_trade_risk_pct : 20.0,
      engulfing_mode: config.engulfing_mode || 'range',
      engulfing_timing: config.engulfing_timing || 'is_opportunity',
      engulfing_volume_confirm: !!config.engulfing_volume_confirm,
      engulfing_lookback: config.engulfing_lookback ?? 1,
      engulfing_streak: config.engulfing_streak ?? 1,
      engulfing_sequential: config.engulfing_sequential !== false,
      engulfing_require_opposite: config.engulfing_require_opposite !== false,
      engulfing_max_expansion_pct: config.engulfing_max_expansion_pct ?? 0,
      macd_pbc_trend_ema: config.macd_pbc_trend_ema ?? 50,
      macd_pbc_lookback: config.macd_pbc_lookback ?? 10,
      macd_pbc_max_continuation: config.macd_pbc_max_continuation ?? 2,
      required_signals: Array.isArray(config.required_signals) ? config.required_signals : [],
      required_exit_signals: Array.isArray(config.required_exit_signals) ? config.required_exit_signals : [],
      exit_signals: Array.isArray(config.exit_signals) ? config.exit_signals : [],
      enabled_signals: Array.isArray(config.enabled_signals) ? config.enabled_signals : [],
      symbols: Array.isArray(config.symbols) ? config.symbols : [],
      watchlist_max_symbols: config.watchlist_max_symbols !== undefined ? config.watchlist_max_symbols : 0,
      watchlist_auto_rotate: !!config.watchlist_auto_rotate,
      watchlist_rotate_interval_min: config.watchlist_rotate_interval_min ?? 15,
      watchlist_locked: !!config.watchlist_locked,
      watchlist_min_score: config.watchlist_min_score !== undefined ? config.watchlist_min_score : 75,
      watchlist_rotate_mode: config.watchlist_rotate_mode || 'score',
      watchlist_htf_freshness_filter: config.watchlist_htf_freshness_filter || 'non_stale',
      watchlist_htf_direction_filter: config.watchlist_htf_direction_filter || 'all',
      watchlist_htf_min_score: config.watchlist_htf_min_score !== undefined ? Number(config.watchlist_htf_min_score) : 55,
      trading_windows: Array.isArray(config.trading_windows) ? config.trading_windows : [],
      single_symbol_configs: Array.isArray(config.single_symbol_configs) ? config.single_symbol_configs : [],
      strategy_variants: Array.isArray(config.strategy_variants) ? config.strategy_variants : [],
      reject_entry_if_sl_exceeds_max: config.reject_entry_if_sl_exceeds_max !== false,
      htf_ema_cross_boost_enabled: config.htf_ema_cross_boost_enabled !== false,
      htf_ema_cross_interval: config.htf_ema_cross_interval || '4h',
      htf_ema_cross_count: config.htf_ema_cross_count ?? 4,
      htf_ema_fast_period: config.htf_ema_fast_period ?? 9,
      htf_ema_slow_period: config.htf_ema_slow_period ?? 21,
      htf_ema_cross_max_boost: config.htf_ema_cross_max_boost !== undefined ? config.htf_ema_cross_max_boost : 25.0,
      htf_ema_cross_rr_weight: config.htf_ema_cross_rr_weight !== undefined ? config.htf_ema_cross_rr_weight : 1.5,
      htf_ema_cross_prefer_fresh: config.htf_ema_cross_prefer_fresh !== false,
      htf_ema_cross_max_bars: config.htf_ema_cross_max_bars !== undefined ? config.htf_ema_cross_max_bars : 6,
      htf_ema_cross_catalog_enabled: !!config.htf_ema_cross_catalog_enabled,
      macd_watchlist_ranking_enabled: !!config.macd_watchlist_ranking_enabled,
      macd_watchlist_interval: config.macd_watchlist_interval || 'default',
      macd_watchlist_mode: config.macd_watchlist_mode || 'all',
      macd_watchlist_min_score: config.macd_watchlist_min_score !== undefined ? Number(config.macd_watchlist_min_score) : 55,
      macd_watchlist_pivot_window: config.macd_watchlist_pivot_window !== undefined ? Number(config.macd_watchlist_pivot_window) : 3,
      macd_watchlist_follow_direction: config.macd_watchlist_follow_direction !== false,
      macd_watchlist_require_pattern: !!config.macd_watchlist_require_pattern,
      mtf_sync_candidate_filter_enabled: !!config.mtf_sync_candidate_filter_enabled,
      mtf_sync_skip_divergent: config.mtf_sync_skip_divergent !== false,
      mtf_sync_min_score: config.mtf_sync_min_score !== undefined ? Number(config.mtf_sync_min_score) : 50,
      mtf_sync_entry_guard_enabled: !!config.mtf_sync_entry_guard_enabled,
      mtf_sync_entry_mode: config.mtf_sync_entry_mode === 'full_sync' ? 'full_sync' : 'partial_or_full',
      mtf_corr_risk_guard_enabled: !!config.mtf_corr_risk_guard_enabled,
      mtf_corr_max_overlap: config.mtf_corr_max_overlap !== undefined ? Number(config.mtf_corr_max_overlap) : 0.75,
      er_filter_enabled: !!config.er_filter_enabled,
      er_filter_period: config.er_filter_period !== undefined ? Number(config.er_filter_period) : 10,
      er_filter_min_threshold: config.er_filter_min_threshold !== undefined ? Number(config.er_filter_min_threshold) : 0.30,
      er_filter_directional: !!config.er_filter_directional,
      er_filter_mode: config.er_filter_mode === 'live' ? 'live' : 'completed',
      er_ranking_boost_enabled: config.er_ranking_boost_enabled !== false,
      er_hysteresis_enabled: !!config.er_hysteresis_enabled,
      er_hysteresis_disable_threshold: config.er_hysteresis_disable_threshold !== undefined ? Number(config.er_hysteresis_disable_threshold) : 0.25,
      sl_atr_period: config.sl_atr_period !== undefined ? Number(config.sl_atr_period) : 14,
      sl_atr_buffer_mult: config.sl_atr_buffer_mult !== undefined ? Number(config.sl_atr_buffer_mult) : 0.2,
      sl_min_atr: config.sl_min_atr !== undefined ? Number(config.sl_min_atr) : 1.2,
      sl_max_atr: config.sl_max_atr !== undefined ? Number(config.sl_max_atr) : 2.5,
      time_stop_enabled: !!config.time_stop_enabled,
      time_stop_candles: config.time_stop_candles !== undefined ? Number(config.time_stop_candles) : 12,
      time_stop_min_mfe_r: config.time_stop_min_mfe_r !== undefined ? Number(config.time_stop_min_mfe_r) : 0.5,
      watchlist_removal_buffer_rank: config.watchlist_removal_buffer_rank !== undefined ? Number(config.watchlist_removal_buffer_rank) : 0,
      scan_max_spread_pct: config.scan_max_spread_pct !== undefined ? Number(config.scan_max_spread_pct) : 0,
      scan_min_listing_age_days: config.scan_min_listing_age_days !== undefined ? Number(config.scan_min_listing_age_days) : 0,
      signal_scoring_enabled: !!config.signal_scoring_enabled,
      signal_min_entry_score: config.signal_min_entry_score !== undefined ? Number(config.signal_min_entry_score) : 75,
      signal_score_w_htf: isAlreadyFlattened && config.signal_score_w_htf !== undefined
        ? Number(config.signal_score_w_htf)
        : (config.signal_score_weights?.htf_trend !== undefined ? Number(config.signal_score_weights.htf_trend) : 25),
      signal_score_w_regime: isAlreadyFlattened && config.signal_score_w_regime !== undefined
        ? Number(config.signal_score_w_regime)
        : (config.signal_score_weights?.regime_quality !== undefined ? Number(config.signal_score_weights.regime_quality) : 25),
      signal_score_w_pullback: isAlreadyFlattened && config.signal_score_w_pullback !== undefined
        ? Number(config.signal_score_w_pullback)
        : (config.signal_score_weights?.pullback_quality !== undefined ? Number(config.signal_score_weights.pullback_quality) : 20),
      signal_score_w_volume: isAlreadyFlattened && config.signal_score_w_volume !== undefined
        ? Number(config.signal_score_w_volume)
        : (config.signal_score_weights?.volume_confirm !== undefined ? Number(config.signal_score_weights.volume_confirm) : 15),
      signal_score_w_momentum: isAlreadyFlattened && config.signal_score_w_momentum !== undefined
        ? Number(config.signal_score_w_momentum)
        : (config.signal_score_weights?.relative_momentum !== undefined ? Number(config.signal_score_weights.relative_momentum) : 10),
      signal_score_w_liquidity: isAlreadyFlattened && config.signal_score_w_liquidity !== undefined
        ? Number(config.signal_score_w_liquidity)
        : (config.signal_score_weights?.liquidity_quality !== undefined ? Number(config.signal_score_weights.liquidity_quality) : 5),
      anti_whipsaw_sl_only: !!config.anti_whipsaw_sl_only,
      ...(config.backtest_config && typeof config.backtest_config === 'object' && !Array.isArray(config.backtest_config)
        ? { backtest_config: { ...config.backtest_config } }
        : {}),
    };

    // Dynamically map params without overwriting live UI edits on already-flattened configs
    Object.keys(params).forEach(k => {
      if (!isAlreadyFlattened || flattened[`signal_params_${k}`] === undefined) {
        flattened[`signal_params_${k}`] = params[k];
      }
    });

    // Populate active signal schema defaults and resolve alias fallbacks
    const activeSignals = Array.from(new Set([
      ...(Array.isArray(config.enabled_signals) ? config.enabled_signals : []),
      ...(Array.isArray(config.exit_signals) ? config.exit_signals : [])
    ]));

    activeSignals.forEach(sigKey => {
      const baseType = getBaseSignalType(sigKey);
      const isEntry = (config.enabled_signals || []).includes(sigKey);
      const isExit = (config.exit_signals || []).includes(sigKey);
      const schema = getSignalParamsSchema(sigKey, baseType, isEntry, isExit);

      schema.forEach(field => {
        if (flattened[field.key] === undefined || flattened[field.key] === null) {
          const pKey = field.baseParamKey;
          let aliasVal = undefined;

          if (pKey === 'entry_ema_fast' || pKey === 'exit_ema_fast') {
            aliasVal = params.exit_ema_fast ?? params.entry_ema_fast ?? params.ema_dual_fast ?? params.ema_fast ?? params.fast_ema;
          } else if (pKey === 'entry_ema_slow' || pKey === 'exit_ema_slow') {
            aliasVal = params.exit_ema_slow ?? params.entry_ema_slow ?? params.ema_dual_slow ?? params.ema_slow ?? params.slow_ema;
          } else if (pKey === 'entry_ema_period' || pKey === 'exit_ema_period') {
            aliasVal = params.exit_ema_period ?? params.entry_ema_period ?? params.ema_period;
          }

          flattened[field.key] = aliasVal !== undefined && aliasVal !== null ? aliasVal : field.defaultValue;
        }
      });
    });

    return flattened;
  } catch (e) { return { ...config }; }
};

export const coerceAndSanitizeConfig = (rawConfig, isNestedVariant = false) => {
  if (!rawConfig) return {};
  try {
    const flat = flattenConfig(rawConfig);
    const c = { ...flat, strategy_label: (flat.strategy_label || '').trim(), discovery_mode: flat.discovery_mode || 'volume' };
    delete c.__flattened;

    // Collect schema-owned signal_params keys for currently active entry/exit signals
    const activeSignalKeys = Array.from(new Set([
      ...(Array.isArray(c.enabled_signals) ? c.enabled_signals : []),
      ...(Array.isArray(c.exit_signals) ? c.exit_signals : []),
    ]));
    const activeSchemaParamNames = new Set();
    activeSignalKeys.forEach(sigKey => {
      const baseType = getBaseSignalType(sigKey);
      const isEntry = (c.enabled_signals || []).includes(sigKey);
      const isExit = (c.exit_signals || []).includes(sigKey);
      getSignalParamsSchema(sigKey, baseType, isEntry, isExit).forEach(f => {
        if (f?.key?.startsWith('signal_params_')) {
          activeSchemaParamNames.add(f.key.substring('signal_params_'.length));
        }
      });
    });
    const isOrphanedSchemaKey = (paramKey) => {
      if (activeSchemaParamNames.has(paramKey)) return false;
      const schemaRoots = [
        'ma_period', 'ema_period', 'entry_ema_period', 'exit_ema_period',
        'entry_ema_fast', 'entry_ema_slow', 'exit_ema_fast', 'exit_ema_slow',
        'ema_dual_', 'engulfing_', 'macd_', 'supertrend_', 'htf_breakout_', 'trigger_candle_exit_',
        'er_', 'noise_band_', 'adx_', 'chop_', 'ema_slope_', 'atr_pct_', 'rvol_', 'mp_', 'vwap_', 'bnf_', 'ma_comp_',
      ];
      return schemaRoots.some(prefix => paramKey === prefix || paramKey.startsWith(prefix));
    };

    // Dynamically reconstruct the signal_params map from any flat keys prefix-matched with signal_params_
    const sp = {};
    Object.keys(flat).forEach(k => {
      if (k.startsWith('signal_params_') && k !== 'signal_params') {
        const paramKey = k.substring('signal_params_'.length);
        if (isOrphanedSchemaKey(paramKey)) return;
        const val = flat[k];
        if (val !== undefined && val !== null && val !== '') {
          if (val === 'true' || val === true) {
            sp[paramKey] = true;
          } else if (val === 'false' || val === false) {
            sp[paramKey] = false;
          } else if (!Number.isNaN(Number(val)) && typeof val !== 'boolean') {
            sp[paramKey] = Number(val);
          } else {
            sp[paramKey] = val;
          }
        }
      }
    });
    c.signal_params = sp;

    // Synchronize duplicate top-level signal keys with signal_params so signal_params is the single source of truth
    const syncTopLevelKeys = [
      'htf_breakout_ref_timeframe', 'htf_breakout_trigger_timeframe', 'htf_breakout_mode',
      'htf_breakout_reference_level', 'htf_breakout_lookback', 'htf_breakout_buffer_pct', 'htf_breakout_max_expansion_pct',
      'engulfing_mode', 'engulfing_timing', 'engulfing_volume_confirm', 'engulfing_lookback',
      'engulfing_streak', 'engulfing_sequential', 'engulfing_require_opposite', 'engulfing_max_expansion_pct',
      'macd_pbc_trend_ema', 'macd_pbc_lookback', 'macd_pbc_max_continuation',
      'macd_div_mode', 'macd_div_min_score', 'macd_div_pivot_window',
      'trigger_candle_exit_n', 'trigger_candle_exit_offset_mode', 'trigger_candle_exit_mode',
      'trigger_candle_exit_timeframe', 'trigger_candle_exit_buffer_pct',
    ];
    syncTopLevelKeys.forEach(k => {
      if (sp[k] !== undefined && sp[k] !== null && sp[k] !== '') {
        c[k] = sp[k];
      }
    });

    // Ensure numeric values where expected
    const numericFields = [
      'risk_pct_per_trade', 'max_total_risk_pct', 'max_open_trades', 'total_sl_guard_usdt',
      'max_single_trade_risk_pct',
      'smart_watchlist_sensitivity',
      'trailing_stop_distance_pct',
      'trailing_stop_rr',
      'knife_trailing_distance_pct',
      'knife_auto_ratchet_be_rr',
      'knife_auto_ratchet_lock_rr',
      'anti_whipsaw_candle_delay',
      'anti_whipsaw_tf_delay_min',
      'scan_pct_threshold', 'scan_lookback', 'scan_min_volume_usdt', 'watchlist_size',
      'watchlist_offset', 'sl_distance_pct', 'sl_min_pct', 'sl_max_pct', 'trailing_guard_buffer_pct',
      'tp_ratio', 'max_trades_per_period', 'trades_period_min', 'max_trades_24h',
      'scanner_signal_depth',
      'engulfing_lookback', 'engulfing_streak', 'engulfing_max_expansion_pct',
      'htf_breakout_lookback', 'htf_breakout_buffer_pct', 'htf_breakout_max_expansion_pct',
      'macd_pbc_trend_ema', 'macd_pbc_lookback', 'macd_pbc_max_continuation',
      'macd_div_min_score', 'macd_div_pivot_window',
      'trigger_candle_exit_n', 'trigger_candle_exit_buffer_pct',
      'min_trade_interval_min', 'trades_jitter_pct', 'paper_starting_balance',
      'testnet_starting_balance', 'live_starting_balance', 'hot_loop_interval_ms',
      'main_loop_interval_ms', 'sl_lookback_period', 'sl_pct_limit',
      'max_open_trades_per_symbol', 'tod_min_winrate', 'leverage',
      'slippage_abort_threshold', 'max_fee_drag_pct', 'htf_ema_cross_count', 'htf_ema_fast_period',
      'htf_ema_slow_period', 'htf_ema_cross_max_boost', 'htf_ema_cross_rr_weight', 'htf_ema_cross_max_bars',
      'watchlist_max_symbols', 'watchlist_rotate_interval_min', 'watchlist_min_score', 'watchlist_htf_min_score',
      'macd_watchlist_min_score', 'macd_watchlist_pivot_window',
      'mtf_sync_min_score', 'mtf_corr_max_overlap',
      'switched_sl_distance_pct', 'peak_rr_switch_threshold', 'peak_rr_switch_count',
      'trailing_activation_rr', 'auto_scale_max_overshoot',
      'auto_adjust_max_trades_min', 'auto_adjust_max_trades_max', 'auto_adjust_max_trades_step',
      'release_risk_est_pnl_min_usdt',
      'release_risk_est_pnl_min_rr',
      'scan_window_duration_sec', 'scan_check_interval_sec',
      'martingale_multiplier', 'martingale_max_steps', 'martingale_reset_threshold_pct',
      'anti_martingale_multiplier', 'anti_martingale_max_steps', 'anti_martingale_max_risk_pct',
      'cold_throttle_step_factor', 'cold_throttle_min_multiplier', 'cold_throttle_recovery_wins',
      'regime_window_trades', 'regime_pf_boost_threshold', 'regime_pf_cut_threshold',
      'regime_wr_boost_pct', 'regime_boost_multiplier', 'regime_throttle_multiplier', 'regime_max_risk_pct',
      'kelly_fraction', 'kelly_window_trades', 'kelly_min_risk_pct', 'kelly_max_risk_pct',
      'er_filter_period', 'er_filter_min_threshold', 'er_hysteresis_disable_threshold',
      'sl_atr_period', 'sl_atr_buffer_mult', 'sl_min_atr', 'sl_max_atr',
      'time_stop_candles', 'time_stop_min_mfe_r',
      'watchlist_removal_buffer_rank', 'scan_max_spread_pct', 'scan_min_listing_age_days',
      'signal_min_entry_score',
      'rate_limit_warning_interval_min', 'log_retention_days', 'trade_retention_days',
    ];

    numericFields.forEach(f => {
      if (c[f] !== undefined && c[f] !== null) {
        if (c[f] === '' || (typeof c[f] === 'string' && c[f].trim() === '')) {
          delete c[f];
        } else {
          const num = Number(c[f]);
          if (Number.isFinite(num)) c[f] = num;
          else delete c[f];
        }
      }
    });

    c.signal_score_weights = {
      htf_trend: Math.max(0, Number(flat.signal_score_w_htf ?? 25)),
      regime_quality: Math.max(0, Number(flat.signal_score_w_regime ?? 25)),
      pullback_quality: Math.max(0, Number(flat.signal_score_w_pullback ?? 20)),
      volume_confirm: Math.max(0, Number(flat.signal_score_w_volume ?? 15)),
      relative_momentum: Math.max(0, Number(flat.signal_score_w_momentum ?? 10)),
      liquidity_quality: Math.max(0, Number(flat.signal_score_w_liquidity ?? 5)),
    };
    delete c.signal_score_w_htf;
    delete c.signal_score_w_regime;
    delete c.signal_score_w_pullback;
    delete c.signal_score_w_volume;
    delete c.signal_score_w_momentum;
    delete c.signal_score_w_liquidity;

    c.scanner_weights = {
      momentum: Number(flat.scanner_weights_momentum ?? 0) / 100,
      volatility: Number(flat.scanner_weights_volatility ?? 0) / 100,
      trend: Number(flat.scanner_weights_trend ?? 0) / 100
    };

    // Remove flattened UI fields after bundling into scanner_weights object
    delete c.scanner_weights_momentum;
    delete c.scanner_weights_volatility;
    delete c.scanner_weights_trend;

    if (c.hibernation_grace_period_sec !== undefined && c.hibernation_grace_period_sec !== null && c.hibernation_grace_period_sec !== '') {
      const num = Number(c.hibernation_grace_period_sec);
      if (Number.isFinite(num)) c.hibernation_grace_period_sec = num;
      else delete c.hibernation_grace_period_sec;
    } else {
      delete c.hibernation_grace_period_sec;
    }

    // UI Conversion: UI percentage back to backend decimal
    if (c.slippage_warning_threshold !== undefined && c.slippage_warning_threshold !== null && c.slippage_warning_threshold !== '') {
      const num = Number(c.slippage_warning_threshold);
      if (Number.isFinite(num)) c.slippage_warning_threshold = num / 100;
      else delete c.slippage_warning_threshold;
    } else {
      delete c.slippage_warning_threshold;
    }

    // Format anti_whipsaw_timeframes as an array of strings
    if (typeof c.anti_whipsaw_timeframes === 'string') {
      c.anti_whipsaw_timeframes = c.anti_whipsaw_timeframes.split(',').map(s => s.trim()).filter(Boolean);
    } else if (!Array.isArray(c.anti_whipsaw_timeframes)) {
      c.anti_whipsaw_timeframes = [];
    }

    if (c.anti_whipsaw_max_tf) {
      c.anti_whipsaw_max_tf = String(c.anti_whipsaw_max_tf).trim();
    }

    // Clean up temporary signal_params_* UI fields
    Object.keys(c).forEach(k => {
      if (k.startsWith('signal_params_') && k !== 'signal_params') {
        delete c[k];
      }
    });

    let variantsSource = rawConfig?.strategy_variants || flat?.strategy_variants;
    if (typeof variantsSource === 'string') {
      try {
        variantsSource = JSON.parse(variantsSource);
      } catch {
        variantsSource = [];
      }
    }

    if (isNestedVariant) {
      // Zero out nested variants within a variant to prevent runaway nesting
      c.strategy_variants = [];
    } else if (Array.isArray(variantsSource)) {
      c.strategy_variants = variantsSource
        .filter(Boolean)
        .map(v => coerceAndSanitizeConfig({ ...v, strategy_label: v.strategy_label || 'Variant' }, true));
    } else {
      c.strategy_variants = [];
    }

    return c;
  } catch (e) {
    return { ...rawConfig };
  }
};
