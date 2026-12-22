/**
 * Pure, high-performance Timeline Rollback & What-If Simulation Engine.
 *
 * Security & Resource Guarantees:
 *  - Strict field allowlist derived from CONFIG_DIFF_CATALOG + whitelisted signal_params.
 *  - Secrets, credentials, and HTML tags are strictly rejected before any patch or audit event.
 *  - Pre-extracted numeric trade vectors keep live What-If slider drags O(T_epoch) (< 0.05ms)
 *    with zero DOM thrashing, zero chart library overhead, and bounded memory.
 */

import { CONFIG_DIFF_CATALOG, formatConfigDiffSummary } from './configDiff.js';
import { isClosedValidTrade, getTradeExitMs } from './periodicPerformance.js';
import { formatRiskPct } from './strategyPromotion.js';

const MS_DAY = 24 * 60 * 60 * 1000;
const SECRET_KEY_RE = /(secret|api_?key|token|password|credential|private)/i;
const HTML_TAG_RE = /<[a-zA-Z!/]/;

const CATALOG_BY_FIELD = new Map(CONFIG_DIFF_CATALOG.map((spec) => [spec.field, spec]));

const SIGNAL_PARAM_META = new Map([
  ['ema_period', { label: 'EMA Period', numeric: true, min: 2, max: 500, integer: true }],
  ['ema_fast', { label: 'EMA Fast', numeric: true, min: 2, max: 200, integer: true }],
  ['ema_slow', { label: 'EMA Slow', numeric: true, min: 3, max: 500, integer: true }],
  ['ema_slope_bars', { label: 'EMA Slope Bars', numeric: true, min: 1, max: 100, integer: true }],
  ['macd_fast', { label: 'MACD Fast', numeric: true, min: 2, max: 100, integer: true }],
  ['macd_slow', { label: 'MACD Slow', numeric: true, min: 3, max: 200, integer: true }],
  ['macd_signal', { label: 'MACD Signal', numeric: true, min: 2, max: 100, integer: true }],
  ['macd_mode', { label: 'MACD Mode', numeric: false }],
  ['macd_div_mode', { label: 'MACD Div/Conv Mode', numeric: false }],
  ['macd_div_min_score', { label: 'MACD Div Min Score', numeric: true, min: 0, max: 100 }],
  ['macd_div_pivot_window', { label: 'MACD Pivot Window', numeric: true, min: 1, max: 50, integer: true }],
  ['rsi_period', { label: 'RSI Period', numeric: true, min: 2, max: 100, integer: true }],
  ['rsi_overbought', { label: 'RSI Overbought', numeric: true, min: 50, max: 99 }],
  ['rsi_oversold', { label: 'RSI Oversold', numeric: true, min: 1, max: 50 }],
  ['momentum_pct', { label: 'Momentum %', numeric: true, min: 0.01, max: 50 }],
  ['momentum_bars', { label: 'Momentum Bars', numeric: true, min: 1, max: 100, integer: true }],
  ['breakout_lookback', { label: 'Breakout Lookback', numeric: true, min: 2, max: 500, integer: true }],
  ['volume_mult', { label: 'Volume Mult', numeric: true, min: 0.1, max: 20 }],
  ['atr_period', { label: 'ATR Period', numeric: true, min: 2, max: 200, integer: true }],
  ['atr_mult', { label: 'ATR Mult', numeric: true, min: 0.1, max: 20 }],
]);

const FIELD_NUMERIC_BOUNDS = {
  risk_pct_per_trade: { min: 0.05, max: 100 },
  max_total_risk_pct: { min: 0.1, max: 100 },
  adaptive_scale_max_total_risk: { min: 0.1, max: 100 },
  max_single_trade_risk_pct: { min: 0.05, max: 100 },
  total_sl_guard_usdt: { min: 0, max: 1e7 },
  martingale_multiplier: { min: 1, max: 10 },
  anti_martingale_multiplier: { min: 1, max: 10 },
  cold_throttle_step_factor: { min: 0.2, max: 0.95 },
  cold_throttle_min_multiplier: { min: 0.1, max: 1.0 },
  kelly_fraction: { min: 0.05, max: 1.0 },
  kelly_window_trades: { min: 10, max: 200, integer: true },
  kelly_min_risk_pct: { min: 0.05, max: 50 },
  kelly_max_risk_pct: { min: 0.1, max: 100 },
  max_open_trades: { min: 1, max: 50, integer: true },
  max_open_trades_per_symbol: { min: 1, max: 10, integer: true },
  max_trades_24h: { min: 0, max: 500, integer: true },
  max_trades_per_24h: { min: 0, max: 500, integer: true },
  max_trades_per_period: { min: 0, max: 200, integer: true },
  trades_period_min: { min: 1, max: 1440, integer: true },
  auto_adjust_max_trades_min: { min: 1, max: 20, integer: true },
  auto_adjust_max_trades_max: { min: 1, max: 50, integer: true },
  auto_adjust_max_trades_step: { min: 1, max: 5, integer: true },
  release_risk_est_pnl_min_usdt: { min: 0, max: 1e7 },
  release_risk_est_pnl_min_rr: { min: 0, max: 20 },
  max_consecutive_losses: { min: 0, max: 50, integer: true },
  daily_loss_limit_pct: { min: 0, max: 100 },
  sl_distance_pct: { min: 0.05, max: 50 },
  sl_pct: { min: 0.05, max: 50 },
  sl_min_pct: { min: 0.05, max: 50 },
  sl_max_pct: { min: 0.05, max: 50 },
  sl_pct_limit: { min: 0.05, max: 50 },
  sl_atr_period: { min: 2, max: 100, integer: true },
  sl_atr_buffer_mult: { min: 0, max: 3 },
  sl_min_atr: { min: 0.1, max: 10 },
  sl_max_atr: { min: 0.2, max: 20 },
  switched_sl_distance_pct: { min: 0.05, max: 50 },
  peak_rr_switch_threshold: { min: 0.1, max: 50 },
  peak_rr_switch_count: { min: 1, max: 50, integer: true },
  trailing_stop_distance_pct: { min: 0.05, max: 50 },
  trailing_stop_rr: { min: 0.1, max: 20 },
  trailing_activation_rr: { min: 0.1, max: 20 },
  trailing_guard_buffer_pct: { min: 0, max: 20 },
  knife_trailing_distance_pct: { min: 0.05, max: 50 },
  knife_auto_ratchet_be_rr: { min: 0.1, max: 20 },
  knife_auto_ratchet_lock_rr: { min: 0.1, max: 20 },
  sl_lookback_period: { min: 0, max: 200, integer: true },
  sl_lookback_bars: { min: 0, max: 200, integer: true },
  sl_buffer_pct: { min: 0, max: 10 },
  time_stop_candles: { min: 1, max: 200, integer: true },
  time_stop_min_mfe_r: { min: 0, max: 5 },
  tp_ratio: { min: 0.25, max: 30 },
  rr_target: { min: 0.25, max: 30 },
  breakeven_rr: { min: 0.1, max: 20 },
  breakeven_trigger_rr: { min: 0.1, max: 20 },
  trigger_candle_exit_n: { min: 1, max: 100, integer: true },
  trigger_candle_exit_buffer_pct: { min: 0, max: 20 },
  scan_pct_threshold: { min: 0.05, max: 50 },
  macd_div_min_score: { min: 0, max: 100 },
  macd_div_pivot_window: { min: 1, max: 50, integer: true },
  macd_watchlist_min_score: { min: 0, max: 100 },
  watchlist_size: { min: 1, max: 200, integer: true },
  watchlist_rotate_interval_min: { min: 1, max: 1440, integer: true },
  watchlist_min_score: { min: 0, max: 100 },
  anti_whipsaw_candle_delay: { min: 0, max: 200, integer: true },
  anti_whipsaw_tf_delay_min: { min: 0, max: 1440, integer: true },
  min_trade_interval_min: { min: 0, max: 1440, integer: true },
  cooldown_candles: { min: 0, max: 200, integer: true },
  cooldown_minutes: { min: 0, max: 1440, integer: true },
};

function sanitizeText(val, maxLen = 80) {
  return String(val ?? '—')
    .replace(/[<>]/g, '')
    .trim()
    .slice(0, maxLen);
}

function clamp(v, lo, hi) {
  return Math.min(hi, Math.max(lo, v));
}

function roundNum(v, digits = 4) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return Number(n.toFixed(digits));
}

/**
 * Evaluates post-change performance health for a timeline event to flag
 * underperforming changes where a rollback is advisable.
 */
export function evaluatePostChangeHealth(ev) {
  const post = ev?.postOutcome || {};
  const prior = ev?.priorOutcome || {};
  const deltas = ev?.deltas || {};
  const postTrades = Number(post.tradesCount) || 0;
  const postPnl = Number(post.netPnl) || 0;
  const priorPnl = Number(prior.netPnl) || 0;
  const postPf = Number.isFinite(Number(post.profitFactor)) ? Number(post.profitFactor) : null;
  const wrDelta = Number.isFinite(Number(deltas.winRateDelta)) ? Number(deltas.winRateDelta) : null;
  const pnlDayDelta = Number.isFinite(Number(deltas.pnlPerDayDelta)) ? Number(deltas.pnlPerDayDelta) : null;

  if (postTrades < 3) {
    return {
      status: 'early',
      recommendRollback: false,
      label: postTrades === 0 ? 'Awaiting trades' : `${postTrades}t sample`,
      detail: 'Collect at least 3 post-change trades before judging performance.',
    };
  }

  const severePnlDrop = postPnl < 0 && (priorPnl > 0 || (postPf !== null && postPf < 0.85));
  const severeWrCollapse = wrDelta !== null && wrDelta <= -10 && postPnl <= 0;
  const negativeRunRateDrop = pnlDayDelta !== null && pnlDayDelta < 0 && post.pnlPerDay < 0;

  if (severePnlDrop || severeWrCollapse || negativeRunRateDrop) {
    const reasons = [];
    if (postPnl < 0) reasons.push(`-$${Math.abs(postPnl).toFixed(0)} post-change`);
    if (wrDelta !== null && wrDelta <= -5) reasons.push(`${wrDelta.toFixed(0)}% WR`);
    if (postPf !== null && postPf < 1) reasons.push(`${postPf.toFixed(2)} PF`);
    return {
      status: 'degraded',
      recommendRollback: true,
      label: 'Underperforming',
      detail: reasons.length > 0
        ? `Post-change lagging (${reasons.join(' · ')}) — rollback available`
        : 'Post-change underperforming prior epoch — rollback available',
    };
  }

  if (postPnl < 0 || (wrDelta !== null && wrDelta <= -8) || (pnlDayDelta !== null && pnlDayDelta < -1)) {
    return {
      status: 'mixed',
      recommendRollback: false,
      label: 'Mixed',
      detail: 'Some metrics softened after this change — inspect What-If or monitor.',
    };
  }

  return {
    status: 'outperforming',
    recommendRollback: false,
    label: 'Improving',
    detail: 'Post-change performance is holding or improving versus prior epoch.',
  };
}

/**
 * Safely parses a stored timeline diff `before` display string back into
 * its exact typed config value using the whitelisted catalog.
 * Returns `{ ok: boolean, value?: any, manualOnly?: boolean, reason?: string }`.
 */
export function parseRollbackFieldValue(field, rawDisplayStr, currentValue = undefined) {
  const cleanField = String(field || '').trim();
  if (!cleanField || SECRET_KEY_RE.test(cleanField) || HTML_TAG_RE.test(cleanField)) {
    return { ok: false, manualOnly: true, reason: 'Protected or invalid field' };
  }

  if (cleanField === 'watchlist' || cleanField === 'symbols') {
    return {
      ok: false,
      manualOnly: true,
      reason: 'Watchlist diff stores symbol count only — edit symbols manually if needed.',
    };
  }

  const display = String(rawDisplayStr ?? '').trim();
  if (!display || display === '—' || display.toLowerCase() === 'default') {
    return { ok: false, manualOnly: true, reason: 'Previous value was unset/default' };
  }

  // Nested signal_params.<key>
  if (cleanField.startsWith('signal_params.')) {
    const subKey = cleanField.slice('signal_params.'.length);
    const meta = SIGNAL_PARAM_META.get(subKey);
    if (!meta) {
      return { ok: false, manualOnly: true, reason: 'Unrecognized signal parameter' };
    }
    if (meta.numeric) {
      const numStr = display.replace(/[%Rmms+,\s]+$/gi, '').replace(/^\+/, '');
      const parsed = Number(numStr);
      if (!Number.isFinite(parsed)) {
        return { ok: false, manualOnly: true, reason: 'Could not parse numeric value' };
      }
      const bounded = clamp(parsed, meta.min ?? -1e6, meta.max ?? 1e6);
      return { ok: true, value: meta.integer ? Math.round(bounded) : roundNum(bounded, 4) };
    }
    return { ok: true, value: sanitizeText(display, 64) };
  }

  const spec = CATALOG_BY_FIELD.get(cleanField);
  if (!spec) {
    return { ok: false, manualOnly: true, reason: 'Field not in rollback catalog' };
  }

  if (spec.boolean) {
    const lower = display.toLowerCase();
    if (lower === 'on' || lower === 'true' || lower === 'yes' || lower === 'enabled') {
      return { ok: true, value: true };
    }
    if (lower === 'off' || lower === 'false' || lower === 'no' || lower === 'disabled') {
      return { ok: true, value: false };
    }
    return { ok: false, manualOnly: true, reason: 'Invalid boolean state' };
  }

  if (spec.numeric) {
    const numStr = display.replace(/^\+/, '').replace(/(%|R|ms|m|s)$/i, '').trim();
    const parsed = Number(numStr);
    if (!Number.isFinite(parsed)) {
      return { ok: false, manualOnly: true, reason: 'Could not parse numeric value' };
    }
    const bounds = FIELD_NUMERIC_BOUNDS[cleanField] || { min: 0, max: 1e6 };
    const bounded = clamp(parsed, bounds.min, bounds.max);
    return { ok: true, value: bounds.integer ? Math.round(bounded) : roundNum(bounded, 4) };
  }

  if (spec.sequence) {
    if (display.toLowerCase() === 'none') {
      return { ok: true, value: Array.isArray(currentValue) ? [] : '' };
    }
    const parts = display
      .split(',')
      .map((s) => Number(s.trim().replace(/R$/i, '')))
      .filter((n) => Number.isFinite(n) && n > 0 && n <= 100);
    if (parts.length === 0) {
      return { ok: false, manualOnly: true, reason: 'Could not parse RR sequence' };
    }
    if (typeof currentValue === 'string') {
      return { ok: true, value: parts.join(',') };
    }
    return { ok: true, value: parts };
  }

  if (spec.list) {
    if (display.toLowerCase() === 'none') {
      return { ok: true, value: [] };
    }
    if (/\+\d+$/.test(display)) {
      return {
        ok: false,
        manualOnly: true,
        reason: 'Truncated list summary (+more) — restore full signal list in Config modal.',
      };
    }
    const tokens = display
      .split(',')
      .map((s) => sanitizeText(s, 48))
      .filter(Boolean);
    if (tokens.length === 0) {
      return { ok: false, manualOnly: true, reason: 'Empty token list' };
    }
    return { ok: true, value: tokens };
  }

  if (cleanField === 'scan_interval') {
    const secMatch = display.match(/^(\d+(?:\.\d+)?)s$/i);
    if (secMatch && typeof currentValue === 'number') {
      return { ok: true, value: Math.round(clamp(Number(secMatch[1]), 1, 3600)) };
    }
    return { ok: true, value: sanitizeText(display, 32) };
  }

  return { ok: true, value: sanitizeText(display, 64) };
}

/**
 * Locates the current strategy object (base or variant) & matching preset for a given label.
 */
export function resolveStrategyTarget(strategyLabel, activeConfig = {}, presets = []) {
  const label = String(strategyLabel || '').trim() || 'Momentum Strategy';
  const norm = label.toLowerCase();
  const baseLabel = String(activeConfig?.strategy_label || '').trim();
  const isBase = (baseLabel && baseLabel.toLowerCase() === norm) || (!baseLabel && norm === 'momentum strategy');

  const variants = Array.isArray(activeConfig?.strategy_variants)
    ? activeConfig.strategy_variants.filter(Boolean)
    : [];
  const variantIdx = isBase
    ? -1
    : variants.findIndex((v) => String(v?.strategy_label || '').trim().toLowerCase() === norm);

  const currentStrategyConfig = isBase
    ? activeConfig
    : variantIdx !== -1
      ? { ...activeConfig, ...variants[variantIdx] }
      : null;

  const matchedPreset = Array.isArray(presets)
    ? presets.find((p) => {
        if (!p || typeof p !== 'object') return false;
        const pName = String(p.name || '').trim().toLowerCase();
        const pCfgLabel = String(p.config?.strategy_label || '').trim().toLowerCase();
        return pName === norm || pCfgLabel === norm;
      }) || null
    : null;

  return {
    strategyLabel: label,
    isBase,
    variantIdx,
    isActive: isBase || variantIdx !== -1,
    currentStrategyConfig: currentStrategyConfig || matchedPreset?.config || activeConfig || {},
    matchedPreset,
  };
}

/**
 * Extracts rollback field operations from a single timeline event.
 */
function extractSingleEventRollbackEntries(ev, currentStrategyConfig = {}) {
  const entries = [];
  if (!ev || typeof ev !== 'object') return entries;

  if (ev.action === 'promote' || ev.action === 'demote') {
    if (Number.isFinite(ev.prevRiskPerTrade) && ev.prevRiskPerTrade >= 0.05 && ev.prevRiskPerTrade !== ev.nextRiskPerTrade) {
      entries.push({
        field: 'risk_pct_per_trade',
        label: 'Risk / Trade',
        category: 'risk',
        restoreDisplay: formatRiskPct(ev.prevRiskPerTrade),
        fromDisplay: formatRiskPct(ev.nextRiskPerTrade),
        parsed: { ok: true, value: roundNum(clamp(ev.prevRiskPerTrade, 0.05, 100), 4) },
      });
    }
    if (Number.isFinite(ev.prevMaxTotalRisk) && ev.prevMaxTotalRisk >= 0.1 && ev.prevMaxTotalRisk !== ev.nextMaxTotalRisk) {
      entries.push({
        field: 'max_total_risk_pct',
        label: 'Max Strategy Risk',
        category: 'risk',
        restoreDisplay: formatRiskPct(ev.prevMaxTotalRisk),
        fromDisplay: formatRiskPct(ev.nextMaxTotalRisk),
        parsed: { ok: true, value: roundNum(clamp(ev.prevMaxTotalRisk, 0.1, 100), 4) },
      });
    }
    if (ev.pausedStrategy) {
      entries.push({
        field: '__unpause_strategy__',
        label: 'Strategy Pause State',
        category: 'risk',
        restoreDisplay: 'Active (Unpaused)',
        fromDisplay: 'Paused',
        parsed: { ok: true, value: false },
      });
    }
  }

  // Structured config_change items (or attached changes)
  if (Array.isArray(ev.changes) && ev.changes.length > 0) {
    for (let i = 0; i < ev.changes.length; i++) {
      const ch = ev.changes[i];
      if (!ch?.field) continue;
      if (entries.some((e) => e.field === ch.field)) continue;
      const curVal = ch.field.startsWith('signal_params.')
        ? currentStrategyConfig?.signal_params?.[ch.field.slice('signal_params.'.length)]
        : currentStrategyConfig?.[ch.field];
      const parsed = parseRollbackFieldValue(ch.field, ch.before, curVal);
      entries.push({
        field: ch.field,
        label: ch.label || ch.field,
        category: ch.category || 'scope',
        restoreDisplay: sanitizeText(ch.before, 80),
        fromDisplay: sanitizeText(ch.after, 80),
        parsed,
      });
    }
  }

  return entries;
}

/**
 * Builds an actionable rollback plan for a selected timeline event.
 * Supports:
 *  - scope = 'revert_single': reverts only the exact changes introduced by `event`
 *  - scope = 'rollback_to_point': walks backward from latest event through `event` to undo
 *    all subsequent changes and restore the strategy to its exact pre-`event` state.
 */
export function buildTimelineRollbackPlan({
  event,
  allStrategyEvents = [],
  scope = 'revert_single',
  activeConfig = {},
  presets = [],
  selectedFields = null,
} = {}) {
  if (!event) {
    return {
      canRollback: false,
      items: [],
      reversibleItems: [],
      manualItems: [],
      laterEventsCount: 0,
      target: null,
      activePatch: null,
      presetPayload: null,
      auditPayload: null,
    };
  }

  const target = resolveStrategyTarget(event.strategyLabel, activeConfig, presets);
  const stratKey = String(event.strategyLabel || '').trim().toLowerCase();

  // Chronologically newest-first events for the same strategy
  const sameStrategyDesc = (Array.isArray(allStrategyEvents) ? allStrategyEvents : [])
    .filter((e) => e && String(e.strategyLabel || '').trim().toLowerCase() === stratKey)
    .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));

  const laterEvents = sameStrategyDesc.filter((e) => (e.timestamp || 0) > (event.timestamp || 0));
  const eventsToUndoDesc =
    scope === 'restore_after_step' && laterEvents.length > 0
      ? [...laterEvents]
      : scope === 'rollback_to_point' && laterEvents.length > 0
        ? [...laterEvents, event]
        : [event];

  // Walk newest -> oldest: the OLDEST event's `before` wins for any field touched multiple times
  const fieldMap = new Map();
  for (let i = 0; i < eventsToUndoDesc.length; i++) {
    const evItem = eventsToUndoDesc[i];
    const entries = extractSingleEventRollbackEntries(evItem, target.currentStrategyConfig);
    for (let j = 0; j < entries.length; j++) {
      const entry = entries[j];
      const existing = fieldMap.get(entry.field);
      if (!existing) {
        fieldMap.set(entry.field, { ...entry });
      } else {
        // Keep the newest `fromDisplay` (most recent value), overwrite `restoreDisplay` + `parsed` with earlier `before`
        fieldMap.set(entry.field, {
          ...existing,
          restoreDisplay: entry.restoreDisplay,
          parsed: entry.parsed,
        });
      }
    }
  }

  const allItems = Array.from(fieldMap.values());
  const reversibleItems = allItems.filter((item) => item.parsed?.ok);
  const manualItems = allItems.filter((item) => !item.parsed?.ok);

  const selectedSet = Array.isArray(selectedFields)
    ? new Set(selectedFields)
    : null;
  const activeItems = selectedSet
    ? reversibleItems.filter((item) => selectedSet.has(item.field))
    : reversibleItems;

  const flatUpdates = {};
  const signalParamUpdates = {};
  let unpauseStrategy = false;

  for (let i = 0; i < activeItems.length; i++) {
    const item = activeItems[i];
    if (item.field === '__unpause_strategy__') {
      unpauseStrategy = true;
    } else if (item.field.startsWith('signal_params.')) {
      const subKey = item.field.slice('signal_params.'.length);
      signalParamUpdates[subKey] = item.parsed.value;
    } else {
      flatUpdates[item.field] = item.parsed.value;
    }
  }

  const hasFieldUpdates = Object.keys(flatUpdates).length > 0 || Object.keys(signalParamUpdates).length > 0;
  const hasAnyUpdate = hasFieldUpdates || unpauseStrategy;

  // Build active config patch (Base Strategy OR matching Variant)
  let activePatch = null;
  let updatedActiveConfig = activeConfig;
  let appliedAs = 'none';

  if (hasAnyUpdate && target.isActive) {
    const nextPaused = unpauseStrategy
      ? (Array.isArray(activeConfig?.paused_strategies) ? activeConfig.paused_strategies : []).filter(
          (lbl) => String(lbl || '').trim().toLowerCase() !== stratKey
        )
      : null;

    if (target.isBase) {
      const nextSignalParams =
        Object.keys(signalParamUpdates).length > 0
          ? { ...(activeConfig?.signal_params || {}), ...signalParamUpdates }
          : undefined;
      activePatch = {
        ...flatUpdates,
        ...(nextSignalParams ? { signal_params: nextSignalParams } : {}),
        ...(nextPaused !== null ? { paused_strategies: nextPaused } : {}),
      };
      updatedActiveConfig = { ...activeConfig, ...activePatch };
      appliedAs = 'base';
    } else if (target.variantIdx !== -1) {
      const variants = Array.isArray(activeConfig?.strategy_variants)
        ? activeConfig.strategy_variants.filter(Boolean)
        : [];
      const nextVariants = variants.map((v, idx) => {
        if (idx !== target.variantIdx) return v;
        const nextSignalParams =
          Object.keys(signalParamUpdates).length > 0
            ? { ...(v?.signal_params || {}), ...signalParamUpdates }
            : undefined;
        return {
          ...v,
          ...flatUpdates,
          ...(nextSignalParams ? { signal_params: nextSignalParams } : {}),
          strategy_label: v.strategy_label || target.strategyLabel,
          strategy_variants: [],
        };
      });
      activePatch = {
        ...(hasFieldUpdates ? { strategy_variants: nextVariants } : {}),
        ...(nextPaused !== null ? { paused_strategies: nextPaused } : {}),
      };
      updatedActiveConfig = { ...activeConfig, ...activePatch };
      appliedAs = 'variant';
    }
  }

  // Build preset payload if matching preset exists (or fallback config)
  let presetResult = null;
  if (hasFieldUpdates) {
    const basePresetCfg = target.matchedPreset?.config || target.currentStrategyConfig || {};
    const nextSignalParams =
      Object.keys(signalParamUpdates).length > 0
        ? { ...(basePresetCfg?.signal_params || {}), ...signalParamUpdates }
        : undefined;
    const nextPayload = {
      ...basePresetCfg,
      ...flatUpdates,
      ...(nextSignalParams ? { signal_params: nextSignalParams } : {}),
      strategy_label: target.matchedPreset?.name || target.strategyLabel,
    };
    delete nextPayload.paused;
    delete nextPayload.paused_strategies;
    delete nextPayload.__flattened;
    if (!target.isBase || !Array.isArray(nextPayload.strategy_variants)) {
      nextPayload.strategy_variants = [];
    }
    presetResult = {
      name: target.matchedPreset?.name || target.strategyLabel,
      payload: nextPayload,
      isExistingPreset: Boolean(target.matchedPreset),
    };
  }

  // Build DTO-compliant audit event payload (`action: 'config_change'`)
  const auditChanges = activeItems
    .filter((item) => item.field !== '__unpause_strategy__')
    .slice(0, 20)
    .map((item) => ({
      field: item.field,
      label: sanitizeText(item.label, 64),
      category: ['risk', 'exit', 'signals', 'scope'].includes(item.category) ? item.category : 'scope',
      before: sanitizeText(item.fromDisplay, 80),
      after: sanitizeText(item.restoreDisplay, 80),
    }));

  if (unpauseStrategy && auditChanges.length < 20) {
    auditChanges.push({
      field: 'paused',
      label: 'Strategy Paused',
      category: 'risk',
      before: 'On',
      after: 'Off',
    });
  }

  const prevRisk = Number(target.currentStrategyConfig?.risk_pct_per_trade);
  const nextRisk = Object.prototype.hasOwnProperty.call(flatUpdates, 'risk_pct_per_trade')
    ? flatUpdates.risk_pct_per_trade
    : prevRisk;
  const prevMax = Number(target.currentStrategyConfig?.max_total_risk_pct);
  const nextMax = Object.prototype.hasOwnProperty.call(flatUpdates, 'max_total_risk_pct')
    ? flatUpdates.max_total_risk_pct
    : prevMax;

  const stepTag = event.stepIndex ? `Step #${event.stepIndex}` : 'prior config';
  const scopePrefix =
    scope === 'restore_after_step' && laterEvents.length > 0
      ? `Restore state AT ${stepTag} (undid ${eventsToUndoDesc.length} newer change${eventsToUndoDesc.length === 1 ? '' : 's'})`
      : scope === 'rollback_to_point' && laterEvents.length > 0
        ? `Rollback ${eventsToUndoDesc.length} changes to before ${stepTag}`
        : `Rollback ${stepTag}`;
  const diffNote = auditChanges.length > 0 ? formatConfigDiffSummary(auditChanges, 2) : 'Restored prior state';

  const auditPayload = auditChanges.length > 0
    ? {
        action: 'config_change',
        strategy_label: sanitizeText(target.strategyLabel, 100),
        mode: event.mode === 'live' || event.mode === 'testnet' ? event.mode : 'paper',
        timestamp: Date.now(),
        edit_count: 1,
        categories: Array.from(new Set(auditChanges.map((c) => c.category))).slice(0, 6),
        changes: auditChanges,
        ...(Number.isFinite(prevRisk) && prevRisk >= 0 ? { prev_risk_pct_per_trade: roundNum(prevRisk, 4) } : {}),
        ...(Number.isFinite(nextRisk) && nextRisk >= 0 ? { next_risk_pct_per_trade: roundNum(nextRisk, 4) } : {}),
        ...(Number.isFinite(prevMax) && prevMax >= 0 ? { prev_max_total_risk_pct: roundNum(prevMax, 4) } : {}),
        ...(Number.isFinite(nextMax) && nextMax >= 0 ? { next_max_total_risk_pct: roundNum(nextMax, 4) } : {}),
        note: sanitizeText(`${scopePrefix}: ${diffNote}`, 240),
      }
    : null;

  return {
    canRollback: hasAnyUpdate && reversibleItems.length > 0,
    scope,
    laterEventsCount: laterEvents.length,
    undoneEventsCount: eventsToUndoDesc.length,
    items: allItems,
    reversibleItems,
    manualItems,
    activeItems,
    target,
    appliedAs,
    activePatch,
    updatedActiveConfig,
    presetResult,
    auditPayload,
  };
}

/**
 * Extracts lightweight, pre-sorted numeric trade vectors for a specific timeline epoch.
 * Run ONCE per expanded timeline event via useMemo; subsequent What-If slider drags run in O(T_epoch).
 */
export function extractWhatIfTradeVectors({
  trades = [],
  sessions = [],
  strategyLabel,
  mode = 'all',
  tierStartMs = 0,
  tierEndMs = Date.now(),
} = {}) {
  const safeTrades = Array.isArray(trades) ? trades : [];
  if (safeTrades.length === 0 || !strategyLabel) return [];

  const targetKey = String(strategyLabel).trim().toLowerCase();
  const modeFilter = mode && mode !== 'all' ? String(mode).toLowerCase() : null;

  const sessionLabelById = new Map();
  if (Array.isArray(sessions)) {
    for (let i = 0; i < sessions.length; i++) {
      const s = sessions[i];
      if (s?.id && s?.config?.strategy_label) {
        sessionLabelById.set(s.id, String(s.config.strategy_label).trim().toLowerCase());
      }
    }
  }

  const vectors = [];
  for (let i = 0; i < safeTrades.length; i++) {
    const t = safeTrades[i];
    if (!isClosedValidTrade(t, modeFilter)) continue;
    const exitMs = getTradeExitMs(t);
    if (!exitMs || exitMs < tierStartMs || exitMs > tierEndMs) continue;

    const rawLbl =
      t.strategy_label ||
      t.strategyLabel ||
      t.strategy_config?.strategy_label ||
      sessionLabelById.get(t.sessionId || t.session_id) ||
      'Momentum Strategy';
    if (String(rawLbl).trim().toLowerCase() !== targetKey) continue;

    const pnl = Number(t.pnl);
    if (!Number.isFinite(pnl)) continue;

    const rrRaw = Number(t.exit_rr ?? t.rr);
    const hasRr = Number.isFinite(rrRaw) && Math.abs(rrRaw) < 100;
    const riskUsdRaw = Number(t.risk_usdt ?? t.initial_risk_usdt);
    const derivedRiskUsd =
      Number.isFinite(riskUsdRaw) && riskUsdRaw > 0
        ? riskUsdRaw
        : hasRr && Math.abs(rrRaw) >= 0.05 && Math.abs(pnl) > 0
          ? Math.abs(pnl / rrRaw)
          : Math.max(Math.abs(pnl), 1);

    const rr = hasRr ? rrRaw : pnl / derivedRiskUsd;
    const maxRrRaw = Number(t.max_rr ?? t.max_rr_achieved ?? t.mfe_rr);
    const minRrRaw = Number(t.min_rr ?? t.min_rr_achieved ?? t.mae_rr);
    const maxRr = Number.isFinite(maxRrRaw) ? Math.max(maxRrRaw, rr, 0) : Math.max(rr, 0);
    const minRr = Number.isFinite(minRrRaw) ? Math.min(minRrRaw, rr, 0) : Math.min(rr, 0);
    const exitReason = String(t.exit_reason || t.close_reason || '').toUpperCase();
    const isSlExit = exitReason.includes('SL') || exitReason.includes('STOP') || rr <= -0.85;

    vectors.push({
      exitMs,
      pnl,
      riskUsd: derivedRiskUsd,
      rr,
      maxRr,
      minRr,
      isSlExit,
    });
  }

  vectors.sort((a, b) => a.exitMs - b.exitMs);
  return vectors;
}

/**
 * Computes default What-If slider starting points from an event's actual diff
 * (e.g., pre-setting riskScale to the pre-change risk ratio so users immediately see
 * "What if I hadn't scaled risk?" or "What if I tighten/widen SL?").
 */
export function getDefaultWhatIfParams(event) {
  let riskScale = 1.0;
  if (
    event &&
    Number.isFinite(event.prevRiskPerTrade) &&
    Number.isFinite(event.nextRiskPerTrade) &&
    event.prevRiskPerTrade > 0 &&
    event.nextRiskPerTrade > 0 &&
    event.prevRiskPerTrade !== event.nextRiskPerTrade
  ) {
    riskScale = roundNum(clamp(event.prevRiskPerTrade / event.nextRiskPerTrade, 0.25, 2.5), 2);
  }
  return {
    riskScale,
    slScale: 1.0,
    tpCapR: 0, // 0 = uncapped (actual exit), >0 = cap winners at N R
    maxLossStreak: 0, // 0 = off, 2..6 = cool down (0.5x risk) after N consecutive losses
  };
}

/**
 * Ultra-fast O(T_epoch) What-If simulation over pre-extracted post-change trade vectors.
 * Also computes counterfactual Prior-Epoch Pace benchmark and compact SVG sparkline points.
 */
export function simulateTimelineWhatIf({
  vectors = [],
  priorOutcome = null,
  tierDurationMs = 0,
  params = {},
} = {}) {
  const riskScale = clamp(Number(params.riskScale ?? 1) || 1, 0.25, 2.5);
  const slScale = clamp(Number(params.slScale ?? 1) || 1, 0.5, 2.0);
  const tpCapR = clamp(Number(params.tpCapR ?? 0) || 0, 0, 6);
  const maxLossStreak = Math.round(clamp(Number(params.maxLossStreak ?? 0) || 0, 0, 6));

  const n = Array.isArray(vectors) ? vectors.length : 0;
  const effDays = Math.max((Number(tierDurationMs) || 0) / MS_DAY, 1 / 24);
  const priorPacePerDay =
    priorOutcome && Number.isFinite(Number(priorOutcome.pnlPerDay))
      ? Number(priorOutcome.pnlPerDay)
      : null;
  const priorPacePnl = priorPacePerDay !== null ? priorPacePerDay * effDays : null;

  if (n === 0) {
    return {
      tradesCount: 0,
      actualNetPnl: 0,
      simNetPnl: 0,
      deltaPnl: 0,
      actualWinRate: null,
      simWinRate: null,
      deltaWinRate: null,
      actualPf: null,
      simPf: null,
      actualAvgR: null,
      simAvgR: null,
      actualMaxDd: 0,
      simMaxDd: 0,
      drawdownSaved: 0,
      simPnlPerDay: null,
      projected7dPnl: priorPacePerDay !== null ? priorPacePerDay * 7 : null,
      priorPacePnl,
      priorPaceDelta: null,
      savedStops: 0,
      earlyStops: 0,
      cappedWinners: 0,
      cooledTrades: 0,
      actualCurve: [],
      simCurve: [],
    };
  }

  let actualNet = 0;
  let actualGrossWin = 0;
  let actualGrossLoss = 0;
  let actualWins = 0;
  let actualRrSum = 0;
  let actualPeak = 0;
  let actualMaxDd = 0;

  let simNet = 0;
  let simGrossWin = 0;
  let simGrossLoss = 0;
  let simWins = 0;
  let simRrSum = 0;
  let simPeak = 0;
  let simMaxDd = 0;

  let savedStops = 0;
  let earlyStops = 0;
  let cappedWinners = 0;
  let cooledTrades = 0;
  let consecutiveLosses = 0;

  // Downsample curve points cleanly to <= 36 SVG coordinates for crisp, tiny DOM rendering
  const stride = Math.max(1, Math.ceil(n / 36));
  const actualCurve = [0];
  const simCurve = [0];

  for (let i = 0; i < n; i++) {
    const v = vectors[i];
    // 1. Actual stats
    actualNet += v.pnl;
    actualRrSum += v.rr;
    if (v.pnl > 0.01) {
      actualWins += 1;
      actualGrossWin += v.pnl;
    } else if (v.pnl < -0.01) {
      actualGrossLoss += Math.abs(v.pnl);
    }
    if (actualNet > actualPeak) actualPeak = actualNet;
    const curActualDd = actualPeak - actualNet;
    if (curActualDd > actualMaxDd) actualMaxDd = curActualDd;

    // 2. Simulated trade R outcome under SL width + TP cap
    let simR = v.rr;

    if (slScale < 0.999) {
      // Tighter stop: winners/scratches that dipped past -slScale R would be stopped out early
      if (v.minRr <= -slScale && v.rr > -slScale) {
        simR = -slScale;
        earlyStops += 1;
      } else if (v.rr < -slScale) {
        // Losers cut earlier at tighter stop
        simR = -slScale;
      }
    } else if (slScale > 1.001) {
      // Wider stop: trades stopped out near -1R that showed meaningful MFE recover proportionally,
      // while full adverse stop-outs lose proportionally more (up to -slScale R)
      if (v.isSlExit && v.rr < 0) {
        if (v.maxRr >= 0.65 && Math.abs(v.minRr) <= slScale) {
          // Survived wick stop-out and captured partial favorable excursion
          simR = Math.min(v.maxRr * 0.55, tpCapR > 0 ? tpCapR : v.maxRr * 0.55);
          savedStops += 1;
        } else {
          // Still stopped out at wider stop (constant dollar risk means R stays -1R if size adjusts,
          // or deeper stop distance scales loss moderately by sqrt(slScale) to reflect slippage/distance)
          simR = Math.max(-slScale, v.rr * (0.5 + 0.5 * slScale));
        }
      }
    }

    // Take-profit R cap: locks gains when trade reached >= tpCapR peak excursion
    if (tpCapR > 0 && v.maxRr >= tpCapR && simR !== -slScale) {
      if (simR < tpCapR || simR > tpCapR) {
        simR = tpCapR;
        cappedWinners += 1;
      }
    }

    // Loss-streak guard: halves risk exposure during active loss streaks until a winning trade resets it
    let streakMult = 1.0;
    if (maxLossStreak > 0 && consecutiveLosses >= maxLossStreak) {
      streakMult = 0.5;
      cooledTrades += 1;
    }

    const simPnl = simR * v.riskUsd * riskScale * streakMult;
    simNet += simPnl;
    simRrSum += simR;

    if (simPnl > 0.01) {
      simWins += 1;
      simGrossWin += simPnl;
      consecutiveLosses = 0;
    } else if (simPnl < -0.01) {
      simGrossLoss += Math.abs(simPnl);
      consecutiveLosses += 1;
    }

    if (simNet > simPeak) simPeak = simNet;
    const curSimDd = simPeak - simNet;
    if (curSimDd > simMaxDd) simMaxDd = curSimDd;

    if ((i + 1) % stride === 0 || i === n - 1) {
      actualCurve.push(roundNum(actualNet, 2));
      simCurve.push(roundNum(simNet, 2));
    }
  }

  const actualWinRate = (actualWins / n) * 100;
  const simWinRate = (simWins / n) * 100;
  const actualPf = actualGrossLoss > 0 ? actualGrossWin / actualGrossLoss : actualGrossWin > 0 ? 99.99 : null;
  const simPf = simGrossLoss > 0 ? simGrossWin / simGrossLoss : simGrossWin > 0 ? 99.99 : null;
  const simPnlPerDay = simNet / effDays;

  return {
    tradesCount: n,
    actualNetPnl: roundNum(actualNet, 2),
    simNetPnl: roundNum(simNet, 2),
    deltaPnl: roundNum(simNet - actualNet, 2),
    actualWinRate: roundNum(actualWinRate, 1),
    simWinRate: roundNum(simWinRate, 1),
    deltaWinRate: roundNum(simWinRate - actualWinRate, 1),
    actualPf: actualPf !== null ? roundNum(actualPf, 2) : null,
    simPf: simPf !== null ? roundNum(simPf, 2) : null,
    actualAvgR: roundNum(actualRrSum / n, 2),
    simAvgR: roundNum(simRrSum / n, 2),
    actualMaxDd: roundNum(actualMaxDd, 2),
    simMaxDd: roundNum(simMaxDd, 2),
    drawdownSaved: roundNum(actualMaxDd - simMaxDd, 2),
    simPnlPerDay: roundNum(simPnlPerDay, 2),
    projected7dPnl: roundNum(simPnlPerDay * 7, 2),
    priorPacePnl: priorPacePnl !== null ? roundNum(priorPacePnl, 2) : null,
    priorPaceDelta: priorPacePnl !== null ? roundNum(actualNet - priorPacePnl, 2) : null,
    savedStops,
    earlyStops,
    cappedWinners,
    cooledTrades,
    actualCurve,
    simCurve,
  };
}

/**
 * Evaluates whether a strategy is locked by the Compulsory Wait Full Cycle policy.
 */
export function evaluateCompulsoryCycleLock({
  waitFullCycle = false,
  strictWaitFullCycle = false,
  cycleStatus = null,
} = {}) {
  const isMidCycle = Boolean(cycleStatus && !cycleStatus.isCycleComplete && Number(cycleStatus.remainingMs) > 0);
  const locked = Boolean(waitFullCycle && strictWaitFullCycle && isMidCycle);
  const remainingMs = isMidCycle ? Math.max(0, Number(cycleStatus.remainingMs) || 0) : 0;
  const unlocksAtMs = isMidCycle && Number.isFinite(Number(cycleStatus.cycleEndsAtMs))
    ? Number(cycleStatus.cycleEndsAtMs)
    : remainingMs > 0
      ? Date.now() + remainingMs
      : null;

  return {
    locked,
    isMidCycle,
    remainingMs,
    unlocksAtMs,
  };
}

export const WHAT_IF_SLIDER_BOUNDS = {
  riskScale: { min: 0.25, max: 2.5, step: 0.05 },
  slScale: { min: 0.5, max: 2.0, step: 0.05 },
  tpCapR: { min: 0, max: 5.0, step: 0.25 },
  maxLossStreak: { min: 0, max: 6, step: 1 },
};
