/** Missing keys inherit; explicit `default` means this strategy's scan interval. */
export function resolveStrategyConfig(base = {}, override = {}) {
  const safeBase = base && typeof base === 'object' ? base : {};
  const safeOverride = override && typeof override === 'object' ? override : {};
  const merged = {
    ...safeBase,
    ...safeOverride,
    signal_params: { ...(safeBase.signal_params || {}), ...(safeOverride.signal_params || {}) },
    signal_timeframes: { ...(safeBase.signal_timeframes || {}), ...(safeOverride.signal_timeframes || {}) },
  };
  if (safeBase.exit_signal_delays || safeOverride.exit_signal_delays) {
    merged.exit_signal_delays = { ...(safeBase.exit_signal_delays || {}), ...(safeOverride.exit_signal_delays || {}) };
  }
  if (safeBase.exit_signal_actions || safeOverride.exit_signal_actions) {
    merged.exit_signal_actions = { ...(safeBase.exit_signal_actions || {}), ...(safeOverride.exit_signal_actions || {}) };
  }
  if (safeBase.scanner_weights || safeOverride.scanner_weights) {
    merged.scanner_weights = { ...(safeBase.scanner_weights || {}), ...(safeOverride.scanner_weights || {}) };
  }
  if (safeBase.signal_score_weights || safeOverride.signal_score_weights) {
    merged.signal_score_weights = { ...(safeBase.signal_score_weights || {}), ...(safeOverride.signal_score_weights || {}) };
  }
  // Never inherit base's strategy_variants list or preset backtest_config onto a resolved variant
  if (!Object.prototype.hasOwnProperty.call(safeOverride, 'strategy_variants')) {
    delete merged.strategy_variants;
  }
  if (!Object.prototype.hasOwnProperty.call(safeOverride, 'backtest_config')) {
    delete merged.backtest_config;
  }
  return merged;
}

export function describeSignalTimeframe(config, key, base = {}) {
  const own = Object.prototype.hasOwnProperty.call(config.signal_timeframes || {}, key);
  const raw = own ? config.signal_timeframes[key] : base.signal_timeframes?.[key];
  return {
    timeframe: raw && raw !== 'default' ? raw : (config.scan_interval || base.scan_interval || '5m'),
    source: own ? (raw === 'default' ? 'Scan default' : 'Custom') : 'Inherited',
  };
}
