/**
 * Pure, whitelisted strategy configuration diff engine.
 *
 * Security & Resource Guarantees:
 *  - Explicit allowlist of trading-impactful parameters across 4 categories:
 *      'risk' | 'exit' | 'signals' | 'scope'
 *  - Secrets, API keys, credentials, UI flags, and no-op / array-order-only edits
 *    are strictly excluded before anything touches localStorage or the API.
 *  - Bounded output: max 20 diff entries per strategy, max 80 chars per value.
 *  - Runs O(K) over ~40 whitelisted keys (< 0.1ms) only on explicit config save.
 */

export const CONFIG_DIFF_COALESCE_WINDOW_MS = 10 * 60 * 1000; // 10 minutes
export const MAX_CONFIG_DIFF_ITEMS = 20;

const SECRET_KEY_RE = /(secret|api_?key|token|password|credential|private)/i;
const HTML_TAG_RE = /[<>]/;

export const CONFIG_CATEGORY_META = {
  risk: { label: 'Risk', shortLabel: 'Risk' },
  exit: { label: 'Exits & SL/TP', shortLabel: 'Exits' },
  signals: { label: 'Signals', shortLabel: 'Signals' },
  scope: { label: 'Scope & Timing', shortLabel: 'Scope' },
};

const fmtPct = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return String(v ?? '—');
  return `${Number(n.toFixed(3))}%`;
};

const fmtNum = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return String(v ?? '—');
  return `${Number(n.toFixed(3))}`;
};

const fmtBool = (v) => (v ? 'On' : 'Off');

const fmtRR = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return String(v ?? '—');
  return `${Number(n.toFixed(2))}R`;
};

const fmtRRSequence = (v) => {
  if (Array.isArray(v)) {
    const clean = v.map((x) => Number(x)).filter(Number.isFinite);
    return clean.length > 0 ? clean.map((x) => `${Number(x.toFixed(2))}R`).join(', ') : 'None';
  }
  if (typeof v === 'string' && v.trim()) {
    return v
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .join(', ');
  }
  return 'Default';
};

const fmtTokenList = (v) => {
  if (!Array.isArray(v)) return 'None';
  const sorted = [...new Set(v.map((item) => String(item || '').trim()).filter(Boolean))].sort();
  if (sorted.length === 0) return 'None';
  if (sorted.length <= 4) return sorted.join(', ');
  return `${sorted.slice(0, 3).join(', ')} +${sorted.length - 3}`;
};

const fmtText = (v) => {
  if (v === null || v === undefined || v === '') return 'Default';
  return String(v).trim();
};

const fmtUpper = (v) => {
  if (v === null || v === undefined || v === '') return 'Default';
  return String(v).trim().toUpperCase();
};

/**
 * Canonical whitelisted trading parameter catalog.
 * Only keys present here (plus leaf keys under `signal_params`) can ever be logged.
 */
export const CONFIG_DIFF_CATALOG = [
  // Risk
  { field: 'risk_pct_per_trade', label: 'Risk / Trade', category: 'risk', format: fmtPct, numeric: true },
  { field: 'max_total_risk_pct', label: 'Max Strategy Risk', category: 'risk', format: fmtPct, numeric: true },
  { field: 'risk_scaling_mode', label: 'Risk Scaling Mode', category: 'risk', format: fmtUpper },
  { field: 'adaptive_scale_max_total_risk', label: 'Adaptive Max Risk', category: 'risk', format: fmtPct, numeric: true },
  { field: 'risk_hardening_enabled', label: 'Risk Hardening', category: 'risk', format: fmtBool, boolean: true },
  { field: 'max_single_trade_risk_pct', label: 'Max Single Trade Risk', category: 'risk', format: fmtPct, numeric: true },
  { field: 'total_sl_guard_usdt', label: 'Total SL Guard $', category: 'risk', format: fmtNum, numeric: true },
  { field: 'martingale_enabled', label: 'Martingale', category: 'risk', format: fmtBool, boolean: true },
  { field: 'martingale_multiplier', label: 'Martingale Mult', category: 'risk', format: fmtNum, numeric: true },
  { field: 'anti_martingale_multiplier', label: 'Anti-Martingale Mult', category: 'risk', format: fmtNum, numeric: true },
  { field: 'cold_throttle_step_factor', label: 'Cold Cut Factor', category: 'risk', format: fmtNum, numeric: true },
  { field: 'cold_throttle_min_multiplier', label: 'Cold Cut Min Floor', category: 'risk', format: fmtNum, numeric: true },
  { field: 'kelly_fraction', label: 'Kelly Fraction', category: 'risk', format: fmtNum, numeric: true },
  { field: 'kelly_window_trades', label: 'Kelly Window Trades', category: 'risk', format: fmtNum, numeric: true },
  { field: 'kelly_min_risk_pct', label: 'Kelly Min Risk', category: 'risk', format: fmtPct, numeric: true },
  { field: 'kelly_max_risk_pct', label: 'Kelly Max Risk', category: 'risk', format: fmtPct, numeric: true },
  { field: 'max_open_trades', label: 'Max Open Trades', category: 'risk', format: fmtNum, numeric: true },
  { field: 'max_open_trades_per_symbol', label: 'Max / Symbol', category: 'risk', format: fmtNum, numeric: true },
  { field: 'max_trades_24h', label: '24h Trade Limit', category: 'risk', format: fmtNum, numeric: true },
  { field: 'max_trades_per_24h', label: '24h Trade Limit', category: 'risk', format: fmtNum, numeric: true },
  { field: 'max_trades_per_period', label: 'Period Trade Limit', category: 'risk', format: fmtNum, numeric: true },
  { field: 'trades_period_min', label: 'Trade Period Window', category: 'risk', format: (v) => (Number.isFinite(Number(v)) ? `${Number(v)}m` : fmtText(v)), numeric: true },
  { field: 'auto_adjust_max_trades_enabled', label: 'Auto-Adjust Max Trades', category: 'risk', format: fmtBool, boolean: true },
  { field: 'auto_adjust_max_trades_min', label: 'Auto-Adjust Min', category: 'risk', format: fmtNum, numeric: true },
  { field: 'auto_adjust_max_trades_max', label: 'Auto-Adjust Max', category: 'risk', format: fmtNum, numeric: true },
  { field: 'auto_adjust_max_trades_step', label: 'Auto-Adjust Step', category: 'risk', format: (v) => (Number.isFinite(Number(v)) ? `+${Number(v)}` : fmtText(v)), numeric: true },
  { field: 'release_risk_on_est_pnl_be', label: 'BE Risk Release', category: 'risk', format: fmtBool, boolean: true },
  { field: 'release_risk_est_pnl_mode', label: 'BE Release Mode', category: 'risk', format: fmtUpper },
  { field: 'release_risk_est_pnl_min_usdt', label: 'BE Release Min $', category: 'risk', format: fmtNum, numeric: true },
  { field: 'release_risk_est_pnl_min_rr', label: 'BE Release Min R', category: 'risk', format: fmtRR, numeric: true },
  { field: 'force_risk_release', label: 'Force Risk Release', category: 'risk', format: fmtBool, boolean: true },
  { field: 'sl_guard_enabled', label: 'SL Guard', category: 'risk', format: fmtBool, boolean: true },
  { field: 'max_consecutive_losses', label: 'Max Loss Streak', category: 'risk', format: fmtNum, numeric: true },
  { field: 'daily_loss_limit_pct', label: 'Daily Loss Limit', category: 'risk', format: fmtPct, numeric: true },
  { field: 'paused', label: 'Strategy Paused', category: 'risk', format: fmtBool, boolean: true },
  { field: 'enabled', label: 'Strategy Enabled', category: 'risk', format: fmtBool, boolean: true },

  // Exits, SL/TP & Dynamic R:R Ratchets
  { field: 'sl_type', label: 'SL Type', category: 'exit', format: fmtUpper },
  { field: 'sl_mode', label: 'SL Mode', category: 'exit', format: fmtUpper },
  { field: 'sl_distance_pct', label: 'Stop Loss %', category: 'exit', format: fmtPct, numeric: true },
  { field: 'sl_pct', label: 'Stop Loss %', category: 'exit', format: fmtPct, numeric: true },
  { field: 'sl_min_pct', label: 'Min SL %', category: 'exit', format: fmtPct, numeric: true },
  { field: 'sl_max_pct', label: 'Max SL %', category: 'exit', format: fmtPct, numeric: true },
  { field: 'sl_pct_limit', label: 'SL % Limit', category: 'exit', format: fmtPct, numeric: true },
  { field: 'sl_lookback_period', label: 'SL Lookback Bars', category: 'exit', format: fmtNum, numeric: true },
  { field: 'sl_lookback_bars', label: 'SL Lookback Bars', category: 'exit', format: fmtNum, numeric: true },
  { field: 'sl_lookback_timeframe', label: 'SL Lookback TF', category: 'exit', format: fmtText },
  { field: 'sl_include_forming_candle', label: 'SL Include Forming', category: 'exit', format: fmtBool, boolean: true },
  { field: 'sl_out_of_bounds_action', label: 'SL Out-of-Bounds', category: 'exit', format: fmtUpper },
  { field: 'sl_atr_period', label: 'SL ATR Period', category: 'exit', format: fmtNum, numeric: true },
  { field: 'sl_atr_buffer_mult', label: 'SL ATR Buffer', category: 'exit', format: fmtNum, numeric: true },
  { field: 'sl_min_atr', label: 'SL Min ATR', category: 'exit', format: fmtNum, numeric: true },
  { field: 'sl_max_atr', label: 'SL Max ATR', category: 'exit', format: fmtNum, numeric: true },
  { field: 'reject_entry_if_sl_exceeds_max', label: 'Reject SL > Max', category: 'exit', format: fmtBool, boolean: true },
  { field: 'sl_buffer_pct', label: 'SL Buffer %', category: 'exit', format: fmtPct, numeric: true },
  { field: 'time_stop_enabled', label: 'Time Stop', category: 'exit', format: fmtBool, boolean: true },
  { field: 'time_stop_candles', label: 'Time Stop Candles', category: 'exit', format: fmtNum, numeric: true },
  { field: 'time_stop_min_mfe_r', label: 'Time Stop Min MFE', category: 'exit', format: fmtRR, numeric: true },
  { field: 'tp_mode', label: 'TP Mode', category: 'exit', format: fmtUpper },
  { field: 'tp_ratio', label: 'TP Ratio', category: 'exit', format: fmtRR, numeric: true },
  { field: 'rr_target', label: 'R:R Target', category: 'exit', format: fmtRR, numeric: true },
  { field: 'live_rr_sequence', label: 'RR Ratchet Triggers', category: 'exit', format: fmtRRSequence, sequence: true },
  { field: 'exit_rr_sequence', label: 'RR Ratchet Locks', category: 'exit', format: fmtRRSequence, sequence: true },
  { field: 'peak_rr_switch_threshold', label: 'Switch Peak RR', category: 'exit', format: fmtRR, numeric: true },
  { field: 'peak_rr_switch_count', label: 'Switch Peak Count', category: 'exit', format: fmtNum, numeric: true },
  { field: 'switched_sl_distance_pct', label: 'Switched SL %', category: 'exit', format: fmtPct, numeric: true },
  { field: 'switched_live_rr_sequence', label: 'Switched RR Triggers', category: 'exit', format: fmtRRSequence, sequence: true },
  { field: 'switched_exit_rr_sequence', label: 'Switched RR Locks', category: 'exit', format: fmtRRSequence, sequence: true },
  { field: 'exit_signals_override_ratchet', label: 'Exit Override Ratchet', category: 'exit', format: fmtBool, boolean: true },
  { field: 'trailing_stop_enabled', label: 'Trailing Stop', category: 'exit', format: fmtBool, boolean: true },
  { field: 'trailing_stop_type', label: 'Trailing Type', category: 'exit', format: fmtUpper },
  { field: 'trailing_execution_mode', label: 'Trailing Exec Mode', category: 'exit', format: fmtUpper },
  { field: 'trailing_stop_distance_pct', label: 'Trailing SL %', category: 'exit', format: fmtPct, numeric: true },
  { field: 'trailing_stop_rr', label: 'Trailing Stop R', category: 'exit', format: fmtRR, numeric: true },
  { field: 'trailing_activation_rr', label: 'Trailing Activate R', category: 'exit', format: fmtRR, numeric: true },
  { field: 'trailing_guard_buffer_pct', label: 'Trailing Buffer %', category: 'exit', format: fmtPct, numeric: true },
  { field: 'trailing_sl_enabled', label: 'Trailing SL', category: 'exit', format: fmtBool, boolean: true },
  { field: 'knife_trailing_enabled', label: 'Knife Trailing', category: 'exit', format: fmtBool, boolean: true },
  { field: 'knife_trailing_distance_pct', label: 'Knife Trail %', category: 'exit', format: fmtPct, numeric: true },
  { field: 'knife_auto_ratchet_be_rr', label: 'Knife Auto-Ratchet BE', category: 'exit', format: fmtRR, numeric: true },
  { field: 'knife_auto_ratchet_lock_rr', label: 'Knife Auto-Ratchet Lock', category: 'exit', format: fmtRR, numeric: true },
  { field: 'breakeven_rr', label: 'Breakeven R', category: 'exit', format: fmtRR, numeric: true },
  { field: 'breakeven_trigger_rr', label: 'Breakeven Trigger', category: 'exit', format: fmtRR, numeric: true },
  { field: 'trigger_candle_exit_enabled', label: 'Trigger Candle Exit', category: 'exit', format: fmtBool, boolean: true },
  { field: 'trigger_candle_exit_n', label: 'Trigger Exit Candles', category: 'exit', format: fmtNum, numeric: true },
  { field: 'trigger_candle_exit_mode', label: 'Trigger Exit Mode', category: 'exit', format: fmtUpper },
  { field: 'trigger_candle_exit_timeframe', label: 'Trigger Exit TF', category: 'exit', format: fmtText },
  { field: 'trigger_candle_exit_buffer_pct', label: 'Trigger Exit Buffer %', category: 'exit', format: fmtPct, numeric: true },

  // Signals
  { field: 'entry_side', label: 'Entry Side', category: 'signals', format: fmtUpper },
  { field: 'signal_gate', label: 'Signal Gate', category: 'signals', format: fmtUpper },
  { field: 'signal_logic', label: 'Entry Signal Logic', category: 'signals', format: fmtUpper },
  { field: 'enabled_signals', label: 'Entry Signals', category: 'signals', format: fmtTokenList, list: true },
  { field: 'required_signals', label: 'Required Signals', category: 'signals', format: fmtTokenList, list: true },
  { field: 'active_signals', label: 'Active Signals', category: 'signals', format: fmtTokenList, list: true },
  { field: 'entry_signals', label: 'Entry Signals', category: 'signals', format: fmtTokenList, list: true },
  { field: 'exit_signals', label: 'Exit Signals', category: 'signals', format: fmtTokenList, list: true },
  { field: 'exit_signal_logic', label: 'Exit Signal Logic', category: 'signals', format: fmtUpper },
  { field: 'required_exit_signals', label: 'Required Exit Signals', category: 'signals', format: fmtTokenList, list: true },
  { field: 'close_confirm_enabled', label: 'Candle Close Confirm', category: 'signals', format: fmtBool, boolean: true },
  { field: 'htf_trend_enabled', label: 'HTF Trend Filter', category: 'signals', format: fmtBool, boolean: true },
  { field: 'htf_timeframe', label: 'HTF Timeframe', category: 'signals', format: fmtText },
  { field: 'htf_ema_cross_boost_enabled', label: 'HTF EMA Boost', category: 'signals', format: fmtBool, boolean: true },
  { field: 'htf_ema_cross_interval', label: 'HTF EMA TF', category: 'signals', format: fmtText },
  { field: 'htf_breakout_mode', label: 'HTF Breakout Mode', category: 'signals', format: fmtUpper },
  { field: 'htf_breakout_ref_timeframe', label: 'HTF Breakout Ref TF', category: 'signals', format: fmtText },
  { field: 'htf_breakout_trigger_timeframe', label: 'HTF Breakout Trig TF', category: 'signals', format: fmtText },
  { field: 'engulfing_mode', label: 'Engulfing Mode', category: 'signals', format: fmtUpper },
  { field: 'engulfing_timing', label: 'Engulfing Timing', category: 'signals', format: fmtUpper },
  { field: 'engulfing_require_opposite', label: 'Engulfing Req Opposite', category: 'signals', format: fmtBool, boolean: true },
  { field: 'macd_div_mode', label: 'MACD Div Mode', category: 'signals', format: fmtUpper },
  { field: 'macd_div_min_score', label: 'MACD Div Min Score', category: 'signals', format: fmtNum, numeric: true },
  { field: 'macd_div_pivot_window', label: 'MACD Div Pivot Window', category: 'signals', format: fmtNum, numeric: true },

  // Scope & Timing
  { field: 'timeframe', label: 'Timeframe', category: 'scope', format: fmtText },
  { field: 'scan_mode', label: 'Scan Mode', category: 'scope', format: fmtUpper },
  { field: 'scan_interval', label: 'Scan Interval', category: 'scope', format: (v) => (typeof v === 'number' && Number.isFinite(v) ? `${v}s` : fmtText(v)) },
  { field: 'scan_pct_threshold', label: 'Move Threshold', category: 'scope', format: fmtPct, numeric: true },
  { field: 'discovery_mode', label: 'Discovery Mode', category: 'scope', format: fmtText },
  { field: 'smart_watchlist_enabled', label: 'Smart Watchlist', category: 'scope', format: fmtBool, boolean: true },
  { field: 'smart_watchlist_sensitivity', label: 'Smart WL Sensitivity', category: 'scope', format: fmtUpper },
  { field: 'watchlist_auto_rotate', label: 'WL Auto-Rotate', category: 'scope', format: fmtBool, boolean: true },
  { field: 'watchlist_rotate_interval_min', label: 'WL Rotate Interval', category: 'scope', format: (v) => (Number.isFinite(Number(v)) ? `${Number(v)}m` : fmtText(v)), numeric: true },
  { field: 'watchlist_min_score', label: 'WL Min Score', category: 'scope', format: fmtNum, numeric: true },
  { field: 'watchlist_rotate_mode', label: 'Watchlist Rotation Priority', category: 'scope', format: fmtText },
  { field: 'macd_watchlist_ranking_enabled', label: 'MACD Watchlist Ranking', category: 'scope', format: fmtBool, boolean: true },
  { field: 'macd_watchlist_interval', label: 'MACD Watchlist TF', category: 'scope', format: fmtText },
  { field: 'macd_watchlist_mode', label: 'MACD Watchlist Pattern', category: 'scope', format: fmtText },
  { field: 'macd_watchlist_min_score', label: 'MACD Watchlist Min Score', category: 'scope', format: fmtNum, numeric: true },
  { field: 'macd_watchlist_follow_direction', label: 'MACD Follow Pattern Dir', category: 'scope', format: fmtBool, boolean: true },
  { field: 'macd_watchlist_require_pattern', label: 'MACD Require Pattern', category: 'scope', format: fmtBool, boolean: true },
  { field: 'watchlist_size', label: 'Watchlist Size', category: 'scope', format: fmtNum, numeric: true },
  { field: 'anti_whipsaw_enabled', label: 'Anti-Whipsaw', category: 'scope', format: fmtBool, boolean: true },
  { field: 'anti_whipsaw_candle_delay', label: 'Anti-Whipsaw Candles', category: 'scope', format: fmtNum, numeric: true },
  { field: 'anti_whipsaw_tf_delay_min', label: 'Anti-Whipsaw Delay', category: 'scope', format: (v) => (Number.isFinite(Number(v)) ? `${Number(v)}m` : fmtText(v)), numeric: true },
  { field: 'anti_whipsaw_per_strategy', label: 'Anti-Whipsaw Per Strat', category: 'scope', format: fmtBool, boolean: true },
  { field: 'min_trade_interval_min', label: 'Trade Cooldown', category: 'scope', format: (v) => (Number.isFinite(Number(v)) ? `${Number(v)}m` : fmtText(v)), numeric: true },
  { field: 'cooldown_candles', label: 'Cooldown Candles', category: 'scope', format: fmtNum, numeric: true },
  { field: 'cooldown_minutes', label: 'Cooldown Minutes', category: 'scope', format: (v) => (Number.isFinite(Number(v)) ? `${Number(v)}m` : fmtText(v)), numeric: true },
];

const SIGNAL_PARAM_ALLOWLIST = new Map([
  ['ema_period', 'EMA Period'],
  ['ema_fast', 'EMA Fast'],
  ['ema_slow', 'EMA Slow'],
  ['ema_slope_bars', 'EMA Slope Bars'],
  ['macd_fast', 'MACD Fast'],
  ['macd_slow', 'MACD Slow'],
  ['macd_signal', 'MACD Signal'],
  ['macd_mode', 'MACD Mode'],
  ['macd_impulse_second_candle_engulf', 'MACD 2nd Candle Engulf'],
  ['macd_impulse_first_candle_engulf_opposite', 'MACD 1st Candle Engulf Opp'],
  ['macd_impulse_first_candle_engulf_any', 'MACD 1st Candle Engulf Any'],
  ['macd_div_mode', 'MACD Div/Conv Mode'],
  ['macd_div_min_score', 'MACD Div Min Score'],
  ['macd_div_pivot_window', 'MACD Pivot Window'],
  ['engulfing_require_opposite', 'Engulfing Req Opposite'],
  ['rsi_period', 'RSI Period'],
  ['rsi_overbought', 'RSI Overbought'],
  ['rsi_oversold', 'RSI Oversold'],
  ['momentum_pct', 'Momentum %'],
  ['momentum_bars', 'Momentum Bars'],
  ['breakout_lookback', 'Breakout Lookback'],
  ['volume_mult', 'Volume Mult'],
  ['atr_period', 'ATR Period'],
  ['atr_mult', 'ATR Mult'],
]);

function sanitizeDisplayValue(raw) {
  return String(raw ?? '—')
    .replace(/[<>]/g, '')
    .trim()
    .slice(0, 80);
}

function normalizeComparable(val, spec) {
  if (val === undefined || val === null || val === '') return null;
  if (spec.boolean) return Boolean(val);
  if (spec.numeric) {
    const n = Number(val);
    return Number.isFinite(n) ? Number(n.toFixed(6)) : null;
  }
  if (spec.list) {
    if (!Array.isArray(val)) return '';
    return [...new Set(val.map((item) => String(item || '').trim().toLowerCase()).filter(Boolean))].sort().join('|');
  }
  if (spec.sequence) {
    return fmtRRSequence(val);
  }
  return String(val).trim().toLowerCase();
}

/**
 * Computes compact, sanitized, whitelisted diffs between two single-strategy config objects.
 */
export function diffSingleStrategyConfig(prevCfg, nextCfg, options = {}) {
  if (!prevCfg || !nextCfg || typeof prevCfg !== 'object' || typeof nextCfg !== 'object') {
    return [];
  }

  const maxItems = Number.isFinite(Number(options?.maxItems)) && Number(options.maxItems) > 0
    ? Number(options.maxItems)
    : MAX_CONFIG_DIFF_ITEMS;
  const changes = [];

  for (let i = 0; i < CONFIG_DIFF_CATALOG.length; i++) {
    const spec = CONFIG_DIFF_CATALOG[i];
    if (SECRET_KEY_RE.test(spec.field)) continue;

    const rawBefore = prevCfg[spec.field];
    const rawAfter = nextCfg[spec.field];
    // Skip fields that are absent on both sides
    if (rawBefore === undefined && rawAfter === undefined) continue;

    const compBefore = normalizeComparable(rawBefore, spec);
    const compAfter = normalizeComparable(rawAfter, spec);
    if (compBefore === compAfter) continue;

    const beforeStr = sanitizeDisplayValue(rawBefore === undefined ? 'Default' : spec.format(rawBefore));
    const afterStr = sanitizeDisplayValue(rawAfter === undefined ? 'Default' : spec.format(rawAfter));
    if (beforeStr === afterStr) continue;

    changes.push({
      field: spec.field,
      label: spec.label,
      category: spec.category,
      before: beforeStr,
      after: afterStr,
    });

    if (changes.length >= maxItems) return changes;
  }

  // Symbols / Watchlist count & membership change (ignore pure reordering)
  const prevSymList = Array.isArray(prevCfg.symbols)
    ? prevCfg.symbols
    : (Array.isArray(prevCfg.watchlist) ? prevCfg.watchlist : null);
  const nextSymList = Array.isArray(nextCfg.symbols)
    ? nextCfg.symbols
    : (Array.isArray(nextCfg.watchlist) ? nextCfg.watchlist : null);
  const wlFieldName = Array.isArray(prevCfg.symbols) || Array.isArray(nextCfg.symbols) ? 'symbols' : 'watchlist';
  if (prevSymList && nextSymList && changes.length < maxItems) {
    const prevSet = [...new Set(prevSymList.map((s) => String(s || '').trim().toUpperCase()).filter(Boolean))].sort();
    const nextSet = [...new Set(nextSymList.map((s) => String(s || '').trim().toUpperCase()).filter(Boolean))].sort();
    if (prevSet.join(',') !== nextSet.join(',')) {
      changes.push({
        field: wlFieldName,
        label: 'Watchlist',
        category: 'scope',
        before: `${prevSet.length} symbol${prevSet.length === 1 ? '' : 's'}`,
        after: `${nextSet.length} symbol${nextSet.length === 1 ? '' : 's'}`,
      });
    }
  }

  // Whitelisted leaf parameters under signal_params
  const prevSp = prevCfg.signal_params && typeof prevCfg.signal_params === 'object' ? prevCfg.signal_params : {};
  const nextSp = nextCfg.signal_params && typeof nextCfg.signal_params === 'object' ? nextCfg.signal_params : {};
  const spKeys = new Set([...Object.keys(prevSp), ...Object.keys(nextSp)]);
  for (const key of spKeys) {
    if (changes.length >= maxItems) break;
    if (SECRET_KEY_RE.test(key) || HTML_TAG_RE.test(key)) continue;
    const label = SIGNAL_PARAM_ALLOWLIST.get(key);
    if (!label) continue;

    const b = prevSp[key];
    const a = nextSp[key];
    if (b === undefined && a === undefined) continue;
    if (typeof b === 'object' || typeof a === 'object') continue;

    const nb = typeof b === 'number' || (typeof b === 'string' && b !== '' && Number.isFinite(Number(b)))
      ? Number(Number(b).toFixed(4))
      : String(b ?? '').trim().toLowerCase();
    const na = typeof a === 'number' || (typeof a === 'string' && a !== '' && Number.isFinite(Number(a)))
      ? Number(Number(a).toFixed(4))
      : String(a ?? '').trim().toLowerCase();
    if (nb === na) continue;

    const beforeStr = sanitizeDisplayValue(b === undefined ? 'Default' : b);
    const afterStr = sanitizeDisplayValue(a === undefined ? 'Default' : a);
    if (beforeStr === afterStr) continue;

    changes.push({
      field: `signal_params.${key}`,
      label,
      category: 'signals',
      before: beforeStr,
      after: afterStr,
    });
  }

  return changes;
}

/**
 * Formats a compact single-line human summary for timeline rows & chart inspection footers.
 * Example: "Stop Loss % 2%→1.5% · R:R Target 2R→2.5R +1 more"
 */
export function formatConfigDiffSummary(changes = [], maxInline = 2) {
  if (!Array.isArray(changes) || changes.length === 0) return 'Strategy parameters updated';
  const shown = changes.slice(0, maxInline).map((c) => `${c.label} ${c.before}→${c.after}`);
  const extra = changes.length - shown.length;
  return extra > 0 ? `${shown.join(' · ')} +${extra} more` : shown.join(' · ');
}

/**
 * Computes wire-ready `config_change` payloads for a root config update (covering both
 * the Base Strategy and any modified Strategy Variants).
 * Returns an empty array if nothing trading-impactful changed (ignoring no-op saves).
 */
export function computeStrategyConfigDiffs(
  prevRootConfig,
  nextRootConfig,
  {
    mode = 'paper',
    source = 'config_modal',
    nowTs = Date.now(),
  } = {}
) {
  if (!prevRootConfig || !nextRootConfig) return [];
  const normMode = String(mode || nextRootConfig.trading_mode || (nextRootConfig.paper_mode ? 'paper' : 'paper')).toLowerCase();
  const safeMode = normMode === 'live' || normMode === 'testnet' ? normMode : 'paper';
  const safeSource = source === 'session_update' ? 'session_update' : 'config_modal';

  const payloads = [];

  const buildPayload = (strategyLabel, prevObj, nextObj, targetName) => {
    const changes = diffSingleStrategyConfig(prevObj, nextObj);
    if (changes.length === 0) return;

    const categories = Array.from(new Set(changes.map((c) => c.category)));
    const safeLabel = String(strategyLabel || 'Momentum Strategy').replace(/[<>]/g, '').trim().slice(0, 100) || 'Momentum Strategy';
    const prevRisk = Number(prevObj?.risk_pct_per_trade);
    const nextRisk = Number(nextObj?.risk_pct_per_trade);
    const prevMax = Number(prevObj?.max_total_risk_pct);
    const nextMax = Number(nextObj?.max_total_risk_pct);

    payloads.push({
      action: 'config_change',
      strategy_label: safeLabel,
      mode: safeMode,
      timestamp: nowTs,
      edit_count: 1,
      categories,
      changes,
      ...(Number.isFinite(prevRisk) && prevRisk >= 0 ? { prev_risk_pct_per_trade: Number(prevRisk.toFixed(4)) } : {}),
      ...(Number.isFinite(nextRisk) && nextRisk >= 0 ? { next_risk_pct_per_trade: Number(nextRisk.toFixed(4)) } : {}),
      ...(Number.isFinite(prevMax) && prevMax >= 0 ? { prev_max_total_risk_pct: Number(prevMax.toFixed(4)) } : {}),
      ...(Number.isFinite(nextMax) && nextMax >= 0 ? { next_max_total_risk_pct: Number(nextMax.toFixed(4)) } : {}),
      applied_targets: [targetName],
      source: safeSource,
      note: formatConfigDiffSummary(changes, 2).slice(0, 240),
    });
  };

  // 1. Base strategy diff
  const baseLabel = nextRootConfig.strategy_label || prevRootConfig.strategy_label || 'Momentum Strategy';
  buildPayload(baseLabel, prevRootConfig, nextRootConfig, 'Base Strategy');

  // 2. Strategy variant diffs (match by strategy_label or index fallback)
  const prevVariants = Array.isArray(prevRootConfig.strategy_variants) ? prevRootConfig.strategy_variants : [];
  const nextVariants = Array.isArray(nextRootConfig.strategy_variants) ? nextRootConfig.strategy_variants : [];

  for (let i = 0; i < nextVariants.length; i++) {
    const nextV = nextVariants[i];
    if (!nextV || typeof nextV !== 'object') continue;
    const nextVLabel = String(nextV.strategy_label || `Variant ${i + 1}`).trim();
    const matchedPrev =
      prevVariants.find(
        (pv) => pv && String(pv.strategy_label || '').trim().toLowerCase() === nextVLabel.toLowerCase()
      ) || prevVariants[i];
    if (!matchedPrev) continue;
    buildPayload(nextVLabel, matchedPrev, nextV, `Variant #${i + 1}`);
  }

  return payloads;
}

/**
 * Merges a rapid follow-up config edit into an earlier config_change event within
 * the 10-minute coalescing window:
 *  - Preserves original `before` for each field
 *  - Updates `after` to the newest value
 *  - Prunes fields that were reverted back to their original `before`
 *  - Increments `editCount`
 */
export function coalesceConfigChangePair(earlierEv, newerEv) {
  const byField = new Map();
  const earlierChanges = Array.isArray(earlierEv?.changes) ? earlierEv.changes : [];
  const newerChanges = Array.isArray(newerEv?.changes) ? newerEv.changes : [];

  for (let i = 0; i < earlierChanges.length; i++) {
    const item = earlierChanges[i];
    if (item?.field) byField.set(item.field, { ...item });
  }
  for (let i = 0; i < newerChanges.length; i++) {
    const item = newerChanges[i];
    if (!item?.field) continue;
    const prev = byField.get(item.field);
    if (prev) {
      if (prev.before === item.after) {
        byField.delete(item.field);
      } else {
        byField.set(item.field, {
          ...prev,
          label: item.label || prev.label,
          category: item.category || prev.category,
          after: item.after,
        });
      }
    } else {
      byField.set(item.field, { ...item });
    }
  }

  const mergedChanges = Array.from(byField.values()).slice(0, MAX_CONFIG_DIFF_ITEMS);
  const categories = Array.from(new Set(mergedChanges.map((c) => c.category)));
  const prevCount = Number(earlierEv?.editCount ?? earlierEv?.edit_count ?? 1) || 1;
  const nextCount = Number(newerEv?.editCount ?? newerEv?.edit_count ?? 1) || 1;
  const mergedTs = Math.max(Number(earlierEv?.timestamp) || 0, Number(newerEv?.timestamp) || 0);

  return {
    ...earlierEv,
    ...newerEv,
    id: earlierEv?.id || newerEv?.id,
    timestamp: mergedTs,
    createdAt: new Date(mergedTs).toISOString(),
    editCount: prevCount + nextCount,
    categories,
    changes: mergedChanges,
    prevRiskPerTrade: earlierEv?.prevRiskPerTrade ?? newerEv?.prevRiskPerTrade ?? 0,
    nextRiskPerTrade: newerEv?.nextRiskPerTrade ?? earlierEv?.nextRiskPerTrade ?? 0,
    prevMaxTotalRisk: earlierEv?.prevMaxTotalRisk ?? newerEv?.prevMaxTotalRisk ?? 0,
    nextMaxTotalRisk: newerEv?.nextMaxTotalRisk ?? earlierEv?.nextMaxTotalRisk ?? 0,
    note: mergedChanges.length > 0 ? formatConfigDiffSummary(mergedChanges, 2) : 'Reverted rapid edit',
  };
}

function summarizePresetHeader(name, cfg) {
  const safeCfg = cfg && typeof cfg === 'object' ? cfg : {};
  const modeRaw = String(safeCfg.trading_mode || (safeCfg.paper_mode ? 'paper' : 'live')).toLowerCase();
  const mode = modeRaw === 'live' ? 'Live' : modeRaw === 'testnet' ? 'Testnet' : 'Paper';
  const rpt = Number(safeCfg.risk_pct_per_trade);
  const mtr = Number(safeCfg.max_total_risk_pct);
  const riskLabel = Number.isFinite(rpt)
    ? (Number.isFinite(mtr) ? `${Number(rpt.toFixed(2))}% / ${Number(mtr.toFixed(2))}%` : `${Number(rpt.toFixed(2))}%`)
    : 'Default';

  const slPct = Number(safeCfg.sl_distance_pct ?? safeCfg.sl_pct);
  const slLabel = Number.isFinite(slPct)
    ? `${Number(slPct.toFixed(2))}%`
    : (safeCfg.sl_type ? String(safeCfg.sl_type).toUpperCase() : 'Default');

  const tpMode = String(safeCfg.tp_mode || '').toLowerCase();
  let tpLabel = 'Default TP';
  if (tpMode === 'fixed' && Number.isFinite(Number(safeCfg.tp_ratio))) {
    tpLabel = `Fixed ${Number(Number(safeCfg.tp_ratio).toFixed(2))}R`;
  } else if (Array.isArray(safeCfg.live_rr_sequence) && safeCfg.live_rr_sequence.length > 0) {
    tpLabel = `Ratchet ${fmtRRSequence(safeCfg.live_rr_sequence)}`;
  } else if (Number.isFinite(Number(safeCfg.tp_ratio))) {
    tpLabel = `${Number(Number(safeCfg.tp_ratio).toFixed(2))}R`;
  }

  const variants = Array.isArray(safeCfg.strategy_variants) ? safeCfg.strategy_variants : [];

  return {
    name: sanitizeDisplayValue(name || safeCfg.strategy_label || 'Strategy', 80),
    mode,
    riskLabel,
    slLabel,
    tpLabel,
    variantCount: variants.length,
  };
}

/**
 * Compares two presets (or Active Draft vs Preset) across base strategy parameters,
 * Dynamic R:R ratchets, signal_params, and strategy_variants.
 * Runs O(K + V*K) in < 0.2ms with zero external dependencies and secret exclusion.
 */
export function comparePresets(leftInput, rightInput) {
  const leftCfg = leftInput?.config && typeof leftInput.config === 'object' ? leftInput.config : (leftInput || {});
  const rightCfg = rightInput?.config && typeof rightInput.config === 'object' ? rightInput.config : (rightInput || {});
  const leftName = leftInput?.name || leftCfg.strategy_label || 'Preset A';
  const rightName = rightInput?.name || rightCfg.strategy_label || 'Preset B';

  const baseChanges = diffSingleStrategyConfig(leftCfg, rightCfg, { maxItems: 120 });

  // Collect matching fields (present on at least one side and equal on both) for optional disclosure
  const sameFields = [];
  for (let i = 0; i < CONFIG_DIFF_CATALOG.length && sameFields.length < 48; i++) {
    const spec = CONFIG_DIFF_CATALOG[i];
    if (SECRET_KEY_RE.test(spec.field)) continue;
    const rawL = leftCfg[spec.field];
    const rawR = rightCfg[spec.field];
    if (rawL === undefined && rawR === undefined) continue;
    const compL = normalizeComparable(rawL, spec);
    const compR = normalizeComparable(rawR, spec);
    if (compL !== compR) continue;
    const valStr = sanitizeDisplayValue(rawL === undefined ? 'Default' : spec.format(rawL));
    sameFields.push({
      field: spec.field,
      label: spec.label,
      category: spec.category,
      value: valStr,
    });
  }

  // Compare strategy_variants by normalized strategy_label
  const leftVariants = Array.isArray(leftCfg.strategy_variants) ? leftCfg.strategy_variants : [];
  const rightVariants = Array.isArray(rightCfg.strategy_variants) ? rightCfg.strategy_variants : [];
  const leftMap = new Map();
  const rightMap = new Map();
  for (let i = 0; i < leftVariants.length; i++) {
    const v = leftVariants[i];
    if (!v || typeof v !== 'object') continue;
    const label = String(v.strategy_label || `Variant ${i + 1}`).trim();
    leftMap.set(label.toLowerCase(), { label, cfg: v });
  }
  for (let i = 0; i < rightVariants.length; i++) {
    const v = rightVariants[i];
    if (!v || typeof v !== 'object') continue;
    const label = String(v.strategy_label || `Variant ${i + 1}`).trim();
    rightMap.set(label.toLowerCase(), { label, cfg: v });
  }

  const allKeys = new Set([...leftMap.keys(), ...rightMap.keys()]);
  const variantComparisons = [];
  let variantDiffCount = 0;
  const categoryCounts = { risk: 0, exit: 0, signals: 0, scope: 0 };

  for (let i = 0; i < baseChanges.length; i++) {
    const cat = baseChanges[i].category;
    if (categoryCounts[cat] !== undefined) categoryCounts[cat] += 1;
  }

  for (const key of allKeys) {
    const lv = leftMap.get(key);
    const rv = rightMap.get(key);
    if (lv && !rv) {
      variantComparisons.push({
        label: lv.label,
        status: 'only_left',
        changes: [],
      });
      variantDiffCount += 1;
    } else if (!lv && rv) {
      variantComparisons.push({
        label: rv.label,
        status: 'only_right',
        changes: [],
      });
      variantDiffCount += 1;
    } else if (lv && rv) {
      const vChanges = diffSingleStrategyConfig(lv.cfg, rv.cfg, { maxItems: 80 });
      for (let j = 0; j < vChanges.length; j++) {
        const cat = vChanges[j].category;
        if (categoryCounts[cat] !== undefined) categoryCounts[cat] += 1;
      }
      variantDiffCount += vChanges.length;
      variantComparisons.push({
        label: rv.label || lv.label,
        status: vChanges.length > 0 ? 'changed' : 'identical',
        changes: vChanges,
      });
    }
  }

  const totalDiffs = baseChanges.length + variantDiffCount;

  return {
    totalDiffs,
    identical: totalDiffs === 0,
    baseChanges,
    sameFields,
    sameCount: sameFields.length,
    categoryCounts,
    variantComparisons,
    leftSummary: summarizePresetHeader(leftName, leftCfg),
    rightSummary: summarizePresetHeader(rightName, rightCfg),
  };
}

const ALLOWED_CATALOG_FIELDS = new Set(CONFIG_DIFF_CATALOG.map((s) => s.field));

/**
 * Builds a strictly allowlisted config patch containing only the selected fields
 * copied from `sourceConfig` (never copies secrets, credentials, or unknown keys).
 */
export function buildSelectivePresetPatch(sourceConfig, selectedFields = []) {
  if (!sourceConfig || typeof sourceConfig !== 'object' || !Array.isArray(selectedFields)) {
    return {};
  }
  const patch = {};
  const nextSignalParams = {};
  let hasSignalParams = false;

  for (let i = 0; i < selectedFields.length; i++) {
    const field = String(selectedFields[i] || '').trim();
    if (!field || SECRET_KEY_RE.test(field) || HTML_TAG_RE.test(field)) continue;

    if (field.startsWith('signal_params.')) {
      const subKey = field.slice('signal_params.'.length);
      if (!SIGNAL_PARAM_ALLOWLIST.has(subKey)) continue;
      if (sourceConfig.signal_params && sourceConfig.signal_params[subKey] !== undefined) {
        nextSignalParams[subKey] = sourceConfig.signal_params[subKey];
        hasSignalParams = true;
      }
      continue;
    }

    if (!ALLOWED_CATALOG_FIELDS.has(field)) continue;
    if (sourceConfig[field] !== undefined) {
      const val = sourceConfig[field];
      patch[field] = Array.isArray(val) ? [...val] : val;
    }
  }

  if (hasSignalParams) {
    patch.signal_params = nextSignalParams;
  }
  return patch;
}

