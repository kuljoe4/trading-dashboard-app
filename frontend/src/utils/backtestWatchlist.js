// Backtest candidates are in-sample observations, never a live-profit guarantee.
const normalize = (value) => typeof value === 'string' ? value.trim().toUpperCase() : '';
const valid = (value) => /^[A-Z0-9]+USDT$/.test(value);
const unique = (values) => [...new Set((Array.isArray(values) ? values : []).map(normalize).filter(valid))];
const finite = (v) => v !== null && v !== undefined && Number.isFinite(Number(v));

export const STATIC_SCOPE_KEYS = [
  'symbols', 'global_scanner_enabled', 'watchlist_auto_rotate', 'watchlist_locked',
  'single_symbol_configs', 'watchlist_offset',
];

export function rankBacktestWatchlist(results) {
  const bySymbol = new Map();
  for (const t of Array.isArray(results?.trades) ? results.trades : []) {
    const s = normalize(t.symbol);
    if (!valid(s)) continue;
    if (!bySymbol.has(s)) bySymbol.set(s, []);
    bySymbol.get(s).push(t);
  }
  const seen = new Set();
  return (Array.isArray(results?.symbolPerformance) ? results.symbolPerformance : []).flatMap(sp => {
    const symbol = normalize(sp.symbol);
    if (!valid(symbol) || seen.has(symbol)) return [];
    seen.add(symbol);
    const trades = bySymbol.get(symbol) || [];
    const closed = trades.filter(t => String(t.exit_reason || '').toUpperCase() !== 'BACKTEST_END_FORCE_CLOSE');
    const complete = finite(sp.totalTrades) && trades.length === Number(sp.totalTrades)
      && trades.every(t => finite(t.pnl) && t.exit_reason && t.exit_ts !== null && t.exit_ts !== undefined && Number.isFinite(new Date(t.exit_ts).valueOf()));
    const ordered = [...closed].sort((a,b) => new Date(a.exit_ts) - new Date(b.exit_ts));
    const pnl = ordered.map(t => Number(t.pnl));
    let streak = 0, maxStreak = 0, equity = 0, peak = 0, drawdown = 0;
    for (const p of pnl) {
      streak = p < 0 ? streak + 1 : 0;
      maxStreak = Math.max(maxStreak, streak);
      equity += p;
      peak = Math.max(peak, equity);
      drawdown = Math.max(drawdown, peak - equity);
    }
    const gains = pnl.filter(p => p > 0).sort((a,b) => b-a);
    const losses = -pnl.filter(p => p < 0).reduce((sum,p) => sum+p,0);
    const profitFactor = losses > 0 ? gains.reduce((sum,p) => sum+p,0)/losses : gains.length ? Infinity : 0;
    const exTop3 = equity - gains.slice(0,3).reduce((sum,p) => sum+p,0);
    const closedPnl = complete ? equity : finite(sp.closedOnlyPnl) ? Number(sp.closedOnlyPnl) : null;
    const robust = complete && pnl.length >= 10 && equity > 0 && profitFactor >= 1.5
      && maxStreak <= 5 && exTop3 > 0;
    // Basic picks remain available even if the old saved run lacks a full ledger,
    // but never include explicitly non-profitable closed-only/force-close results.
    const recommended = sp.isRecommended === true && Number(sp.totalPnl) > 0
      && (closedPnl === null || closedPnl > 0);
    return [{ symbol, recommended, robust, complete, closedPnl,
      closedTrades: complete ? pnl.length : null, profitFactor: complete ? profitFactor : null,
      lossStreak: complete ? maxStreak : null, exTop3: complete ? exTop3 : null,
      realizedDrawdown: complete ? drawdown : null, totalPnl: Number(sp.totalPnl) || 0 }];
  }).sort((a,b) => (b.closedPnl ?? b.totalPnl) - (a.closedPnl ?? a.totalPnl));
}

export function buildStaticWatchlistPatch(config, symbols, baseExclusions = []) {
  const next = unique(symbols);
  if (!next.length) throw new Error('Select at least one pair. An empty watchlist cannot be applied.');
  const excluded = new Set([...unique(config?.excluded_symbols), ...unique(baseExclusions)]);
  const blocked = next.filter(s => excluded.has(s));
  if (blocked.length) throw new Error(`Excluded pairs cannot be selected: ${blocked.join(', ')}.`);
  const limit = Number(config?.watchlist_max_symbols || 0);
  if (limit > 0 && next.length > limit) throw new Error(`Select no more than the configured limit of ${limit} pairs.`);
  const solo = Array.isArray(config?.single_symbol_configs) ? config.single_symbol_configs : [];
  return {
    symbols: next,
    global_scanner_enabled: false,
    watchlist_auto_rotate: false,
    watchlist_locked: true,
    watchlist_offset: 0,
    // Keep solo settings recoverable, but disable all so they cannot add pairs or
    // override the strategy that actually produced the backtest.
    single_symbol_configs: solo.map(s => ({ ...s, enabled: false })),
  };
}

export function hasInheritedScope(config) {
  return Array.isArray(config?.strategy_variants) && config.strategy_variants.some(v =>
    STATIC_SCOPE_KEYS.some(k => !Object.hasOwn(v || {}, k)));
}
export function scopeSnapshot(config) {
  return JSON.stringify(Object.fromEntries([...STATIC_SCOPE_KEYS, 'excluded_symbols',
    'watchlist_max_symbols'].map(k => [k, config?.[k]])));
}

export function staticWatchlistChanges(config, patch) {
  const old = unique(config?.symbols);
  return { added: patch.symbols.filter(s => !old.includes(s)),
    removed: old.filter(s => !patch.symbols.includes(s)),
    retained: patch.symbols.filter(s => old.includes(s)),
    activeSoloCount: (Array.isArray(config?.single_symbol_configs) ? config.single_symbol_configs : []).filter(s => s.enabled).length };
}
