const STORAGE_KEY = 'momentum_backtest_history_v1';
const IDB_NAME = 'momentum_backtest_history_db_v1';
const IDB_STORE = 'runs';
const IDB_KEY = 'history_v1';

export const MAX_SAVED_RUNS = 100;
const MAX_STORED_EQUITY_POINTS = 160;
const MAX_LOCALSTORAGE_BYTES = 2_800_000; // Leave generous headroom inside typical 5MB localStorage quota

const downsampleEquityCurve = (points, maxPoints = MAX_STORED_EQUITY_POINTS) => {
  if (!Array.isArray(points) || points.length <= maxPoints) {
    return Array.isArray(points) ? points : [];
  }
  const out = [];
  const step = (points.length - 1) / (maxPoints - 1);
  for (let i = 0; i < maxPoints - 1; i++) {
    out.push(points[Math.round(i * step)]);
  }
  out.push(points[points.length - 1]);
  return out;
};

const compactTradeForStorage = (t) => {
  if (!t || typeof t !== 'object') return null;
  // Strip heavy candle arrays so up to 100 saved runs stay fast and lightweight
  const { candles, entry_candles, ...rest } = t;
  return rest;
};

const compactResultForStorage = (result) => {
  if (!result || typeof result !== 'object') return null;
  // Omit duplicate `config` inside `result` when serializing (re-attached by reference on load)
  const { config: _omitDupConfig, ...restResult } = result;
  return {
    ...restResult,
    trades: Array.isArray(result.trades)
      ? result.trades.map(compactTradeForStorage).filter(Boolean)
      : [],
    equityCurve: downsampleEquityCurve(result.equityCurve, MAX_STORED_EQUITY_POINTS),
    symbolPerformance: Array.isArray(result.symbolPerformance)
      ? result.symbolPerformance
      : [],
  };
};

const rehydrateRunEntry = (item) => {
  if (!item || typeof item !== 'object' || !item.id || !item.result) return null;
  if (item.config && !item.result.config) {
    return {
      ...item,
      result: {
        ...item.result,
        config: item.config,
      },
    };
  }
  return item;
};

// Optional IndexedDB deep backing store (async, ~tens/hundreds of MB quota, zero main-thread blocking)
const openHistoryDb = () => {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      let settled = false;
      const settle = (db) => {
        if (settled) {
          try { db?.close(); } catch { /* noop */ }
          return;
        }
        settled = true;
        resolve(db);
      };
      req.onsuccess = () => settle(req.result);
      req.onerror = () => settle(null);
      req.onblocked = () => settle(null);
    } catch {
      resolve(null);
    }
  });
};

const writeRunsToIdb = async (runs) => {
  const db = await openHistoryDb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(runs.slice(0, MAX_SAVED_RUNS), IDB_KEY);
      tx.oncomplete = () => {
        try { db.close(); } catch { /* noop */ }
        resolve(true);
      };
      tx.onerror = () => {
        try { db.close(); } catch { /* noop */ }
        resolve(false);
      };
    } catch {
      try { db.close(); } catch { /* noop */ }
      resolve(false);
    }
  });
};

const readRunsFromIdb = async () => {
  const db = await openHistoryDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(IDB_KEY);
      req.onsuccess = () => {
        const val = req.result;
        try { db.close(); } catch { /* noop */ }
        resolve(Array.isArray(val) ? val.map(rehydrateRunEntry).filter(Boolean) : null);
      };
      req.onerror = () => {
        try { db.close(); } catch { /* noop */ }
        resolve(null);
      };
    } catch {
      try { db.close(); } catch { /* noop */ }
      resolve(null);
    }
  });
};

const stripDuplicateResultConfigForSerialize = (items) =>
  items.map((item) => {
    if (!item || !item.result) return item;
    if (item.config && item.result.config) {
      const { config: _dup, ...restRes } = item.result;
      return { ...item, result: restRes };
    }
    return item;
  });

const mergeRunLists = (primary = [], secondary = []) => {
  const seen = new Set();
  const merged = [];
  for (const list of [primary, secondary]) {
    for (const item of list || []) {
      const normalized = rehydrateRunEntry(item);
      if (!normalized || seen.has(normalized.id)) continue;
      seen.add(normalized.id);
      merged.push(normalized);
    }
  }
  merged.sort((a, b) => (Number(b.savedAt) || 0) - (Number(a.savedAt) || 0));
  return merged.slice(0, MAX_SAVED_RUNS);
};

// In-memory cache holds the complete hydrated list (up to MAX_SAVED_RUNS) even when localStorage
// only holds a quota-trimmed subset while IndexedDB holds all runs.
let memoryHistoryCache = null;

export const loadBacktestHistory = () => {
  try {
    if (typeof localStorage === 'undefined') {
      return Array.isArray(memoryHistoryCache) ? memoryHistoryCache : [];
    }
    const raw = localStorage.getItem(STORAGE_KEY);
    const fromLs = raw
      ? (Array.isArray(JSON.parse(raw)) ? JSON.parse(raw).map(rehydrateRunEntry).filter(Boolean) : [])
      : [];
    if (Array.isArray(memoryHistoryCache) && memoryHistoryCache.length > 0) {
      // Only merge if localStorage wasn't intentionally wiped externally
      if (fromLs.length > 0) {
        return mergeRunLists(memoryHistoryCache, fromLs);
      }
    }
    return fromLs;
  } catch (_) {
    return Array.isArray(memoryHistoryCache) ? memoryHistoryCache : [];
  }
};

/**
 * Asynchronously hydrates full backtest history (up to MAX_SAVED_RUNS = 100) from IndexedDB
 * and merges it with any synchronous localStorage entries.
 */
export const hydrateBacktestHistory = async () => {
  const fromLs = loadBacktestHistory();
  const fromIdb = await readRunsFromIdb();
  if (!fromIdb || fromIdb.length === 0) {
    memoryHistoryCache = fromLs;
    if (fromLs.length > 0) {
      void writeRunsToIdb(stripDuplicateResultConfigForSerialize(fromLs));
    }
    return fromLs;
  }
  const merged = mergeRunLists(fromLs, fromIdb);
  memoryHistoryCache = merged;
  return merged;
};

const persistBacktestHistory = (items) => {
  const capped = (Array.isArray(items) ? items : []).slice(0, MAX_SAVED_RUNS);
  const serializable = stripDuplicateResultConfigForSerialize(capped);
  memoryHistoryCache = capped.map(rehydrateRunEntry).filter(Boolean);

  // Fire-and-forget write to IndexedDB so all up-to-100 runs survive even if localStorage trims
  void writeRunsToIdb(serializable);

  try {
    if (typeof localStorage === 'undefined') return;
    let next = serializable;
    while (next.length > 0) {
      try {
        const json = JSON.stringify(next);
        if (json.length > MAX_LOCALSTORAGE_BYTES && next.length > 1) {
          next = next.slice(0, Math.max(1, Math.floor(next.length * 0.75)));
          continue;
        }
        localStorage.setItem(STORAGE_KEY, json);
        return;
      } catch (_) {
        next = next.slice(0, Math.max(1, Math.floor(next.length * 0.75)));
        if (next.length === 1) {
          try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
          } catch (__) { /* noop */ }
          return;
        }
      }
    }
    localStorage.setItem(STORAGE_KEY, '[]');
  } catch (_) { /* noop */ }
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

  const resolvedConfig = (config && typeof config === 'object')
    ? config
    : (result?.config && typeof result.config === 'object' ? result.config : null);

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
    config: resolvedConfig,
    summary: {
      totalPnl: Number(compactResult.totalPnl) || 0,
      pnlPct: Number(compactResult.pnlPct) || 0,
      winRate: Number(compactResult.winRate) || 0,
      totalTrades: Number(compactResult.totalTrades) || 0,
      profitFactor: Number(compactResult.profitFactor) || 0,
      maxDrawdownPct: Number(compactResult.maxDrawdownPct) || 0,
      sharpeRatio: Number(compactResult.sharpeRatio) || 0,
    },
    result: resolvedConfig ? { ...compactResult, config: resolvedConfig } : compactResult,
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

export const deleteBacktestRuns = (ids = []) => {
  const removeSet = new Set(Array.isArray(ids) ? ids : []);
  if (removeSet.size === 0) return loadBacktestHistory();
  const existing = loadBacktestHistory();
  const next = existing.filter((item) => !removeSet.has(item.id));
  persistBacktestHistory(next);
  return next;
};

export const clearBacktestHistory = () => {
  memoryHistoryCache = [];
  persistBacktestHistory([]);
  return [];
};
