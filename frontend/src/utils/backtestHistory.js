const STORAGE_KEY = 'momentum_backtest_history_v1';
const MAX_SAVED_RUNS = 20;

const compactTradeForStorage = (t) => {
  if (!t || typeof t !== 'object') return null;
  // Strip heavy candle arrays so 20 saved runs fit comfortably inside localStorage quota
  const { candles, entry_candles, ...rest } = t;
  return rest;
};

const compactResultForStorage = (result) => {
  if (!result || typeof result !== 'object') return null;
  return {
    ...result,
    trades: Array.isArray(result.trades)
      ? result.trades.map(compactTradeForStorage).filter(Boolean)
      : [],
    equityCurve: Array.isArray(result.equityCurve)
      ? result.equityCurve.slice(-400)
      : [],
    symbolPerformance: Array.isArray(result.symbolPerformance)
      ? result.symbolPerformance
      : [],
  };
};

export const loadBacktestHistory = () => {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item) => item && item.id && item.result) : [];
  } catch (_) {
    return [];
  }
};

const persistBacktestHistory = (items) => {
  try {
    if (typeof localStorage === 'undefined') return;
    let next = items.slice(0, MAX_SAVED_RUNS);
    // Gracefully trim oldest entries if storage quota is tight
    while (next.length > 0) {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
        return;
      } catch (_) {
        next = next.slice(0, Math.max(1, Math.floor(next.length * 0.75)));
        if (next.length === 1) {
          try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
          } catch (__) {}
          return;
        }
      }
    }
    localStorage.setItem(STORAGE_KEY, '[]');
  } catch (_) {}
};

export const saveBacktestRun = ({
  strategyLabel,
  sourceType,
  symbols,
  days,
  scanInterval,
  startingBalance,
  useGlobalScanner,
  config,
  result,
}) => {
  const compactResult = compactResultForStorage(result);
  if (!compactResult) return loadBacktestHistory();

  const entry = {
    id: `bt-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    savedAt: Date.now(),
    strategyLabel: String(strategyLabel || 'Strategy'),
    sourceType: String(sourceType || 'active'),
    symbols: Array.isArray(symbols) ? symbols.slice(0, 50) : [],
    days: Number(days) || 14,
    scanInterval: String(scanInterval || '5m'),
    startingBalance: Number(startingBalance) || 10000,
    ...(typeof useGlobalScanner === 'boolean' ? { useGlobalScanner } : {}),
    config: config && typeof config === 'object' ? config : null,
    summary: {
      totalPnl: Number(compactResult.totalPnl) || 0,
      pnlPct: Number(compactResult.pnlPct) || 0,
      winRate: Number(compactResult.winRate) || 0,
      totalTrades: Number(compactResult.totalTrades) || 0,
      profitFactor: Number(compactResult.profitFactor) || 0,
      maxDrawdownPct: Number(compactResult.maxDrawdownPct) || 0,
      sharpeRatio: Number(compactResult.sharpeRatio) || 0,
    },
    result: compactResult,
  };

  const existing = loadBacktestHistory();
  const next = [entry, ...existing].slice(0, MAX_SAVED_RUNS);
  persistBacktestHistory(next);
  return next;
};

export const deleteBacktestRun = (id) => {
  const existing = loadBacktestHistory();
  const next = existing.filter((item) => item.id !== id);
  persistBacktestHistory(next);
  return next;
};

export const clearBacktestHistory = () => {
  persistBacktestHistory([]);
  return [];
};
