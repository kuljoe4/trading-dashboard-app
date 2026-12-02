/** Keep the same precedence contract as the frontend strategyConfig resolver. */
export function resolveStrategyConfig<T>(base: T, override: Partial<T>): T {
  const b = base as any;
  const v = override as any;
  return {
    ...b, ...v,
    signal_params: { ...b.signal_params, ...v.signal_params },
    signal_timeframes: { ...b.signal_timeframes, ...v.signal_timeframes },
  };
}

function normalizeSymbolToken(sym: unknown): string {
  return typeof sym === 'string' ? sym.trim().toUpperCase() : '';
}

/**
 * Collect all symbols explicitly pinned in static watchlists (`symbols: [...]`)
 * across enabled strategies. Static watchlists take precedence so dynamic
 * discovery strategies never scan, subscribe to, or enter these symbols.
 */
export function collectReservedStaticSymbols(
  strategyConfigs: Array<{ enabled?: boolean; symbols?: string[]; excluded_symbols?: string[] }> | null | undefined,
): Set<string> {
  const reserved = new Set<string>();
  if (!Array.isArray(strategyConfigs)) return reserved;
  for (const sc of strategyConfigs) {
    if (!sc || sc.enabled === false) continue;
    if (!Array.isArray(sc.symbols) || sc.symbols.length === 0) continue;
    const scExcluded = new Set<string>();
    if (Array.isArray(sc.excluded_symbols)) {
      for (const ex of sc.excluded_symbols) {
        const normEx = normalizeSymbolToken(ex);
        if (normEx) scExcluded.add(normEx);
      }
    }
    for (const raw of sc.symbols) {
      const sym = normalizeSymbolToken(raw);
      if (sym && !scExcluded.has(sym)) {
        reserved.add(sym);
      }
    }
  }
  return reserved;
}

/**
 * Returns true if the strategy explicitly pins `symbol` in its own static
 * watchlist (`symbols`) or an enabled `single_symbol_configs` entry.
 */
export function strategyOwnsStaticSymbol(
  sc: { symbols?: string[]; single_symbol_configs?: Array<{ symbol?: string; enabled?: boolean }> } | null | undefined,
  symbol: string,
): boolean {
  const normTarget = normalizeSymbolToken(symbol);
  if (!sc || !normTarget) return false;
  if (Array.isArray(sc.symbols) && sc.symbols.length > 0) {
    for (const raw of sc.symbols) {
      if (normalizeSymbolToken(raw) === normTarget) return true;
    }
  }
  if (Array.isArray(sc.single_symbol_configs) && sc.single_symbol_configs.length > 0) {
    for (const entry of sc.single_symbol_configs) {
      if (entry && entry.enabled !== false && normalizeSymbolToken(entry.symbol) === normTarget) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Combines active-position exclusions with static-watchlist reservations for
 * strategies that do not explicitly own those static symbols.
 */
export function buildEffectiveExcludedSymbols(
  sc: { symbols?: string[]; single_symbol_configs?: Array<{ symbol?: string; enabled?: boolean }> } | null | undefined,
  activePositionSymbols: string[] | null | undefined,
  reservedStaticSymbols: Set<string> | null | undefined,
): string[] {
  const base = Array.isArray(activePositionSymbols) ? activePositionSymbols : [];
  if (!reservedStaticSymbols || reservedStaticSymbols.size === 0) {
    return base;
  }
  const hasOwnStatic = Boolean(sc && Array.isArray(sc.symbols) && sc.symbols.length > 0);
  if (hasOwnStatic) {
    // Explicit static strategies only scan their own sc.symbols + single_symbol_configs
    return base;
  }
  const combined = new Set<string>(base);
  for (const sym of reservedStaticSymbols) {
    if (!strategyOwnsStaticSymbol(sc, sym)) {
      combined.add(sym);
    }
  }
  return Array.from(combined);
}

