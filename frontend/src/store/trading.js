import {
  dualEngineEnabled,
  enginePath,
  engineStorageKey,
  getSelectedEngine,
  registerPopstateEngineHandler,
  selectedEngine,
  setSelectedEngine,
} from '../utils/engineMode.js'
import { createWithEqualityFn } from 'zustand/traditional'
import { persist, createJSONStorage } from 'zustand/middleware'
import { sessionAPI, normalizeUrl, setApiEngineMode, formatApiErrorMessage } from '../api/client.js'
import { CONFIG_LIMITS, ENGINE_CONSTANTS } from '../constants/configLimits.js'
import { pickBestRotationCandidate, extractHtfEmaCross, formatHtfCrossCompact } from '../utils/htfEmaCross.js'
import { isGatingState } from '../utils/gating.js'
import {
  applyTheme,
  DEFAULT_APPEARANCE,
  loadAppearanceSettings,
  saveAppearanceSettings,
  normalizeAppearance,
} from '../lib/theme.js'
import {
  readPersistedJson,
  writePersistedJson,
  sanitizeLogFilters,
} from '../utils/filterPersistence.js'
import { createResumeBarrier, createFrameCoalescer } from '../utils/resumeSyncGuard.js'
import { computeStrategyConfigDiffs } from '../utils/configDiff.js'
import {
  loadViewMode,
  saveViewMode,
  applyViewModeAttribute,
  getNextViewMode,
  getClientStreamProfile,
  isSimplifiedMode,
  getViewReductionPct,
  getSimplifiedHistoryInitialLimit,
} from '../utils/viewMode.js'

applyViewModeAttribute(loadViewMode());

const toNumber = (v, f = 0) => { const p = Number(v); return Number.isFinite(p) ? p : f; }
const MAX_LOG_LINES = 500;
const DEFAULT_LOG_FILTERS = { info: true, warn: true, error: true };
let activeSyncPromise = null;
let syncRetryTimeout = null;
let detailRefreshTimeout = null;
let lastDetailRefreshTs = 0;
let wsErrorDebounceTimeout = null;
let wsReconnectTimeout = null;
let lastAuxFetchTs = 0;
let resumeSyncSafetyTimeout = null;
let lastResumeWakeupTs = null;
let engineGeneration = 0;
const resumeBarrier = createResumeBarrier({ maxBarrierMs: 2200 });
let activeFrameCoalescer = null;
const engineSnapshots = {};

const createDebouncedLocalStorage = (debounceMs = 2500) => {
  const isBrowser = typeof window !== 'undefined' && typeof document !== 'undefined';
  const pendingWrites = new Map();
  const lastWritten = new Map();
  let flushTimer = null;

  const flush = () => {
    if (flushTimer !== null) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
    if (pendingWrites.size === 0) return;
    for (const [key, val] of pendingWrites.entries()) {
      pendingWrites.delete(key);
      if (lastWritten.get(key) === val) continue;
      try {
        localStorage.setItem(key, val);
        lastWritten.set(key, val);
      } catch (_) {}
    }
  };

  if (isBrowser) {
    const onVisibilityChange = () => {
      if (document.hidden) flush();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', flush);
  }

  return {
    getItem: (name) => {
      if (pendingWrites.has(name)) return pendingWrites.get(name);
      try {
        const val = localStorage.getItem(name);
        if (val !== null) lastWritten.set(name, val);
        return val;
      } catch (_) {
        return null;
      }
    },
    setItem: (name, value) => {
      if (lastWritten.get(name) === value && !pendingWrites.has(name)) return;
      if (!isBrowser || debounceMs <= 0) {
        try {
          localStorage.setItem(name, value);
          lastWritten.set(name, value);
        } catch (_) {}
        return;
      }
      pendingWrites.set(name, value);
      if (flushTimer === null) {
        flushTimer = setTimeout(flush, debounceMs);
      }
    },
    removeItem: (name) => {
      pendingWrites.delete(name);
      lastWritten.delete(name);
      try {
        localStorage.removeItem(name);
      } catch (_) {}
    },
  };
};

const debouncedLocalStorage = createDebouncedLocalStorage(2500);
const prewarmInFlight = {};
const inFlightAuxRequests = new Map();

export const getEngineGeneration = () => engineGeneration;

export const getEngineSnapshotStatus = (mode) => {
  const snap = mode ? engineSnapshots[mode] : null;
  if (!snap || !snap.initialStatusLoaded) return null;
  return Boolean(snap.sessionActive);
};

export const getEngineSnapshotData = (mode) => {
  if (!mode) return null;
  const mem = engineSnapshots[mode];
  if (mem && typeof mem === 'object') {
    return {
      mode,
      source: mem.initialStatusLoaded ? 'live_cache' : 'persisted',
      sessionActive: Boolean(mem.sessionActive),
      sessionPaused: Boolean(mem.sessionPaused),
      pausedStrategies: Array.isArray(mem.pausedStrategies) ? mem.pausedStrategies : [],
      activeTrades: Array.isArray(mem.activeTrades) ? mem.activeTrades : [],
      strategyId: mem.strategyId || null,
      config: mem.config || null,
      sessionTradeHistory: Array.isArray(mem.sessionTradeHistory) ? mem.sessionTradeHistory : [],
      tradeHistory: Array.isArray(mem.tradeHistory) ? mem.tradeHistory : [],
      initialStatusLoaded: Boolean(mem.initialStatusLoaded),
    };
  }
  const persisted = readPersistedEngineState(mode);
  if (persisted && typeof persisted === 'object') {
    return {
      mode,
      source: 'persisted',
      sessionActive: Boolean(persisted.sessionActive),
      sessionPaused: Boolean(persisted.sessionPaused),
      pausedStrategies: Array.isArray(persisted.pausedStrategies) ? persisted.pausedStrategies : [],
      activeTrades: Array.isArray(persisted.activeTrades) ? persisted.activeTrades : [],
      strategyId: persisted.strategyId || null,
      config: persisted.config || null,
      sessionTradeHistory: Array.isArray(persisted.sessionTradeHistory) ? persisted.sessionTradeHistory : [],
      tradeHistory: Array.isArray(persisted.tradeHistory) ? persisted.tradeHistory : [],
      initialStatusLoaded: false,
    };
  }
  return null;
};

const clearEngineTimers = () => {
  activeSyncPromise = null;
  lastAuxFetchTs = 0;
  inFlightAuxRequests.clear();
  resumeBarrier.clearBarrier();
  resumeBarrier.resetServerClock();
  lastResumeWakeupTs = null;
  if (activeFrameCoalescer) {
    activeFrameCoalescer.clearPending();
    activeFrameCoalescer = null;
  }
  if (syncRetryTimeout) {
    clearTimeout(syncRetryTimeout);
    syncRetryTimeout = null;
  }
  if (detailRefreshTimeout) {
    clearTimeout(detailRefreshTimeout);
    detailRefreshTimeout = null;
  }
  if (resumeSyncSafetyTimeout) {
    clearTimeout(resumeSyncSafetyTimeout);
    resumeSyncSafetyTimeout = null;
  }
  if (wsErrorDebounceTimeout) {
    clearTimeout(wsErrorDebounceTimeout);
    wsErrorDebounceTimeout = null;
  }
  if (wsReconnectTimeout) {
    clearTimeout(wsReconnectTimeout);
    wsReconnectTimeout = null;
  }
};

const triggerDetailRefresh = (get, fetchSessions = false, immediate = false) => {
  const now = Date.now();
  const reqGen = engineGeneration;
  const reqEngine = getSelectedEngine();
  const runRefresh = () => {
    if (reqGen !== engineGeneration || getSelectedEngine() !== reqEngine) return;
    if (typeof get().fetchAnalytics === 'function') get().fetchAnalytics();
    if (typeof get().fetchTradeHistory === 'function') {
      const st = get();
      const refreshLimit = Array.isArray(st.tradeHistory) && st.tradeHistory.length > 0
        ? Math.min(Math.max(Number(st.historyLimit) || 250, 50), 250)
        : (st.historyLimit || 250);
      get().fetchTradeHistory('all', refreshLimit);
    }
    if (fetchSessions && typeof get().fetchSessions === 'function') get().fetchSessions();
  };

  if (immediate && (now - lastDetailRefreshTs > 300)) {
    lastDetailRefreshTs = now;
    if (detailRefreshTimeout) {
      clearTimeout(detailRefreshTimeout);
      detailRefreshTimeout = null;
    }
    runRefresh();
    return;
  }

  if (detailRefreshTimeout) clearTimeout(detailRefreshTimeout);
  detailRefreshTimeout = setTimeout(() => {
    detailRefreshTimeout = null;
    lastDetailRefreshTs = Date.now();
    runRefresh();
  }, 25);
};


// Anti-flicker metric resolver: prevents transient 0/null/undefined payloads from zero-resetting active store values
export const resolveNonZeroMetric = (nextVal, currentVal, isResuming = false) => {
  if (nextVal !== undefined && nextVal !== null) {
    const num = toNumber(nextVal);
    if (num !== 0 || !isResuming || currentVal === 0) return num;
    return currentVal;
  }
  return currentVal ?? 0;
};

// Protects account balance from transient 0 payloads during active sessions, WS reconnects, or API hiccups
export const resolveSafeBalance = (nextVal, currentVal, allowExplicitZero = false) => {
  if (nextVal !== undefined && nextVal !== null) {
    const num = toNumber(nextVal);
    if (num > 0 || allowExplicitZero || toNumber(currentVal, 0) <= 0) return num;
    return toNumber(currentVal, 0);
  }
  return toNumber(currentVal, 0);
};

// Detects whether an empty activeTrades snapshot during startup/resume has real closure evidence
// (new entry/closure count, realized PnL change, closed trade ID in history, or variant closure).
export const hasEmptyResumeClosureEvidence = ({
  incomingEntryCount,
  prevEntryCount,
  incomingRealizedPnl,
  prevRealizedPnl,
  incomingHistory,
  currentActiveTrades = [],
  incomingVariantStats,
  prevVariantStats,
  cachedVariants,
}) => Boolean(
  (incomingEntryCount !== undefined && incomingEntryCount !== null && toNumber(incomingEntryCount, 0) > toNumber(prevEntryCount, 0)) ||
  (incomingRealizedPnl !== undefined && incomingRealizedPnl !== null && Math.abs(toNumber(incomingRealizedPnl, 0) - toNumber(prevRealizedPnl, 0)) > 1e-6) ||
  (Array.isArray(incomingHistory) && incomingHistory.some((h) => h?.id && currentActiveTrades.some((t) => t?.id === h.id))) ||
  (incomingVariantStats && typeof incomingVariantStats === 'object' && Object.entries(incomingVariantStats).some(([lbl, v]) => {
    if (!v || typeof v !== 'object') return false;
    const prevV = prevVariantStats?.[lbl] || cachedVariants?.[lbl];
    if (!prevV) return false;
    return toNumber(v.activeTradeCount, 0) === 0 &&
      v.realizedPnl !== undefined && v.realizedPnl !== null &&
      Math.abs(toNumber(v.realizedPnl, 0) - toNumber(prevV.realizedPnl, 0)) > 1e-6;
  }))
);

export const createEmptyLastKnownPnl = (sessionId = null) => ({
  sessionId: sessionId || null,
  realizedPnl: 0,
  activePnl: 0,
  totalPnl: 0,
  entryCount: 0,
  hitCount: 0,
  totalRiskPct: 0,
  totalSlUsed: 0,
  totalEstPnlToRealize: 0,
  maxRr: 0,
  variants: {},
  trades: {},
  updatedAt: 0,
});

const getTradeCacheKey = (t) => (t?.id ? String(t.id) : (t?.symbol ? String(t.symbol) : null));

export const isTradeUnpricedZero = (t, fallback = null) => {
  if (!t || typeof t !== 'object') return false;
  if (t.status && t.status !== 'OPEN') return false;
  const pnl = toNumber(t.pnl, 0);
  if (pnl !== 0) return false;
  const ep = toNumber(t.entry_price ?? fallback?.entry_price, 0);
  const cp = toNumber(t.current_price, 0);
  return ep > 0 && (cp === 0 || Math.abs(cp - ep) < 1e-12);
};

export const mergeTradeWithCachedPnl = (trade, cachedTradesMap = {}, holdZero = false) => {
  if (!trade || typeof trade !== 'object') return trade;
  if (trade.status && trade.status !== 'OPEN') return trade;
  const idKey = trade.id ? String(trade.id) : null;
  const symKey = trade.symbol ? String(trade.symbol) : null;
  const cached = (idKey && cachedTradesMap[idKey]) || (symKey && cachedTradesMap[symKey]) || null;
  if (!cached) return trade;

  const shouldRestorePnl = toNumber(cached.pnl, 0) !== 0 && (holdZero || isTradeUnpricedZero(trade, cached)) && toNumber(trade.pnl, 0) === 0;
  const shouldRestoreEstOnly = !shouldRestorePnl && holdZero && toNumber(trade.est_pnl_to_realize, 0) === 0 && toNumber(cached.est_pnl_to_realize, 0) !== 0;

  if (!shouldRestorePnl && !shouldRestoreEstOnly) return trade;

  if (shouldRestoreEstOnly) {
    return {
      ...trade,
      est_pnl_to_realize: toNumber(cached.est_pnl_to_realize, 0),
      exit_rr: toNumber(trade.exit_rr, 0) !== 0 ? trade.exit_rr : toNumber(cached.exit_rr, 0),
    };
  }

  const ep = toNumber(trade.entry_price, 0);
  const cp = toNumber(trade.current_price, 0);
  const hasRealPrice = ep > 0 && cp > 0 && Math.abs(cp - ep) >= 1e-12;

  return {
    ...trade,
    pnl: toNumber(cached.pnl, 0),
    pnl_pct: toNumber(trade.pnl_pct, 0) !== 0 ? trade.pnl_pct : toNumber(cached.pnl_pct, 0),
    rr: toNumber(trade.rr, 0) !== 0 ? trade.rr : toNumber(cached.rr, 0),
    max_rr: toNumber(trade.max_rr, 0) !== 0 ? trade.max_rr : toNumber(cached.max_rr, 0),
    max_rr_achieved: toNumber(trade.max_rr_achieved, 0) !== 0 ? trade.max_rr_achieved : toNumber(cached.max_rr, 0),
    min_rr_achieved: toNumber(trade.min_rr_achieved, 0) !== 0 ? trade.min_rr_achieved : toNumber(cached.min_rr_achieved, 0),
    est_pnl_to_realize: toNumber(trade.est_pnl_to_realize, 0) !== 0 ? trade.est_pnl_to_realize : toNumber(cached.est_pnl_to_realize, 0),
    exit_rr: toNumber(trade.exit_rr, 0) !== 0 ? trade.exit_rr : toNumber(cached.exit_rr, 0),
    current_price: hasRealPrice ? cp : (toNumber(cached.current_price, 0) || trade.current_price),
  };
};

export const reconcileLastKnownPnl = ({
  prevCache,
  sessionId,
  sessionActive,
  stopped = false,
  activeTrades = [],
  variantStats = {},
  totalPnl,
  realizedPnl,
  activePnl,
  entryCount,
  hitCount,
  totalRiskPct,
  totalSlUsed,
  totalEstPnlToRealize,
  maxRr,
  holdZero = false,
  isAuthoritativeTradeList = false,
  baseLabel = 'Momentum Strategy',
}) => {
  const prev = prevCache && typeof prevCache === 'object' ? prevCache : createEmptyLastKnownPnl(sessionId);
  const normalizedSid = sessionId || prev.sessionId || null;

  // New session ID starts a clean PnL cache
  if (sessionId && prev.sessionId && sessionId !== prev.sessionId) {
    const fresh = createEmptyLastKnownPnl(sessionId);
    return reconcileLastKnownPnl({
      prevCache: fresh,
      sessionId,
      sessionActive,
      stopped,
      activeTrades,
      variantStats,
      totalPnl,
      realizedPnl,
      activePnl,
      entryCount,
      hitCount,
      totalRiskPct,
      totalSlUsed,
      totalEstPnlToRealize,
      maxRr,
      holdZero: false,
      isAuthoritativeTradeList,
      baseLabel,
    });
  }

  const now = Date.now();
  const nextTrades = {};
  const openList = Array.isArray(activeTrades) ? activeTrades : [];
  const openActiveByLabel = {};
  const openRiskByLabel = {};
  const openEstByLabel = {};
  const openCountByLabel = {};
  const unpricedLabels = {};
  let resolvedActiveFromTrades = 0;
  let computedMaxRrFromTrades = 0;

  if (!stopped && sessionActive) {
    if (openList.length > 0) {
      for (let i = 0; i < openList.length; i++) {
        const t = openList[i];
        if (!t || (t.status && t.status !== 'OPEN')) continue;
        const key = getTradeCacheKey(t);
        if (!key) continue;
        const prevEntry = prev.trades?.[key] || (t.symbol ? prev.trades?.[t.symbol] : null);
        const tPnl = toNumber(t.pnl, 0);
        const isUnpriced = isTradeUnpricedZero(t, prevEntry);
        const usePrev = Boolean(prevEntry && toNumber(prevEntry.pnl, 0) !== 0 && tPnl === 0 && (holdZero || isUnpriced));
        const entry = usePrev
          ? {
              ...prevEntry,
              entry_price: toNumber(t.entry_price, 0) || toNumber(prevEntry.entry_price, 0),
              updatedAt: prevEntry.updatedAt || now,
            }
          : {
              pnl: tPnl,
              pnl_pct: toNumber(t.pnl_pct, 0),
              rr: toNumber(t.rr, 0),
              max_rr: toNumber(t.max_rr ?? t.max_rr_achieved, 0),
              min_rr_achieved: toNumber(t.min_rr_achieved ?? t.min_rr, 0),
              est_pnl_to_realize: toNumber(t.est_pnl_to_realize, 0),
              exit_rr: toNumber(t.exit_rr, 0),
              entry_price: toNumber(t.entry_price, 0) || toNumber(prevEntry?.entry_price, 0),
              current_price: toNumber(t.current_price, 0),
              updatedAt: now,
            };
        nextTrades[key] = entry;
        if (t.symbol && String(t.symbol) !== key) {
          nextTrades[String(t.symbol)] = entry;
        }
        const effectivePnl = toNumber(entry.pnl, 0);
        const effectiveEst = toNumber(entry.est_pnl_to_realize, 0);
        resolvedActiveFromTrades += effectivePnl;
        const entryPeakRr = toNumber(entry.max_rr ?? entry.rr, 0);
        if (entryPeakRr > computedMaxRrFromTrades) computedMaxRrFromTrades = entryPeakRr;

        const lbl = t.strategy_label || baseLabel || 'Momentum Strategy';
        openActiveByLabel[lbl] = (openActiveByLabel[lbl] || 0) + effectivePnl;
        openRiskByLabel[lbl] = (openRiskByLabel[lbl] || 0) + toNumber(t.risk_usdt, 0);
        openEstByLabel[lbl] = (openEstByLabel[lbl] || 0) + effectiveEst;
        openCountByLabel[lbl] = (openCountByLabel[lbl] || 0) + 1;
        if (usePrev || isUnpriced) {
          unpricedLabels[lbl] = true;
        }
      }
    } else if (!isAuthoritativeTradeList && prev.trades && typeof prev.trades === 'object') {
      Object.assign(nextTrades, prev.trades);
    }
  }

  const rawActiveCandidate = activePnl !== undefined && activePnl !== null
    ? toNumber(activePnl, 0)
    : (openList.length > 0 ? resolvedActiveFromTrades : (isAuthoritativeTradeList ? 0 : undefined));

  const hasAnyUnpricedRestored = Object.keys(unpricedLabels).length > 0;
  let nextActivePnl = 0;
  if (stopped || (!sessionActive && openList.length === 0)) {
    nextActivePnl = 0;
  } else if (isAuthoritativeTradeList && openList.length === 0 && !holdZero) {
    nextActivePnl = 0;
  } else {
    const candidate = rawActiveCandidate !== undefined ? rawActiveCandidate : resolvedActiveFromTrades;
    const prevActive = toNumber(prev.activePnl, 0);
    if (hasAnyUnpricedRestored && resolvedActiveFromTrades !== 0) {
      nextActivePnl = resolvedActiveFromTrades;
    } else if (candidate !== 0) {
      nextActivePnl = candidate;
    } else if (resolvedActiveFromTrades !== 0) {
      nextActivePnl = resolvedActiveFromTrades;
    } else if (prevActive !== 0 && (holdZero || (openList.length > 0 && openList.every((t) => {
      const k = getTradeCacheKey(t);
      const pe = (k && prev.trades?.[k]) || (t?.symbol && prev.trades?.[t.symbol]) || null;
      return isTradeUnpricedZero(t, pe);
    })))) {
      nextActivePnl = prevActive;
    } else {
      nextActivePnl = candidate;
    }
  }

  const activeWasRestoredFromCache = !stopped && (
    (hasAnyUnpricedRestored && resolvedActiveFromTrades !== 0 && toNumber(activePnl, 0) !== nextActivePnl) ||
    (rawActiveCandidate !== undefined && toNumber(rawActiveCandidate, 0) === 0 && nextActivePnl !== 0)
  );
  const derivedRealized = realizedPnl !== undefined && realizedPnl !== null
    ? realizedPnl
    : (totalPnl !== undefined && totalPnl !== null ? toNumber(totalPnl, 0) - toNumber(rawActiveCandidate ?? 0, 0) : undefined);
  const nextRealizedPnl = resolveNonZeroMetric(derivedRealized, toNumber(prev.realizedPnl, 0), holdZero || hasAnyUnpricedRestored);
  const totalCandidate = (activeWasRestoredFromCache && totalPnl !== undefined && totalPnl !== null)
    ? toNumber(nextRealizedPnl, 0) + toNumber(nextActivePnl, 0)
    : totalPnl;
  const nextTotalPnl = resolveNonZeroMetric(totalCandidate, toNumber(prev.totalPnl, 0), holdZero || hasAnyUnpricedRestored);

  const openCleared = stopped || (isAuthoritativeTradeList && openList.length === 0 && !holdZero);
  const candidateMaxRr = maxRr !== undefined && maxRr !== null ? toNumber(maxRr, 0) : computedMaxRrFromTrades;
  const nextMaxRr = openCleared
    ? 0
    : resolveNonZeroMetric(Math.max(candidateMaxRr, computedMaxRrFromTrades), toNumber(prev.maxRr, 0), holdZero || hasAnyUnpricedRestored);
  const nextEntryCount = entryCount !== undefined && entryCount !== null
    ? (holdZero ? Math.max(toNumber(entryCount, 0), toNumber(prev.entryCount, 0)) : toNumber(entryCount, 0))
    : toNumber(prev.entryCount, 0);
  const nextHitCount = hitCount !== undefined && hitCount !== null
    ? (holdZero ? Math.max(toNumber(hitCount, 0), toNumber(prev.hitCount, 0)) : toNumber(hitCount, 0))
    : toNumber(prev.hitCount, 0);
  const nextRiskPct = openCleared ? 0 : resolveNonZeroMetric(totalRiskPct, toNumber(prev.totalRiskPct, 0), holdZero || hasAnyUnpricedRestored);
  const nextSlUsed = openCleared ? 0 : resolveNonZeroMetric(totalSlUsed, toNumber(prev.totalSlUsed, 0), holdZero || hasAnyUnpricedRestored);
  const nextEstPnl = openCleared ? 0 : resolveNonZeroMetric(totalEstPnlToRealize, toNumber(prev.totalEstPnlToRealize, 0), holdZero || hasAnyUnpricedRestored);

  const nextVariants = { ...(prev.variants && typeof prev.variants === 'object' ? prev.variants : {}) };
  if (variantStats && typeof variantStats === 'object') {
    for (const [label, v] of Object.entries(variantStats)) {
      if (!v || typeof v !== 'object') continue;
      const pv = nextVariants[label] || {};
      const labelGuard = holdZero || Boolean(unpricedLabels[label]);
      const vActiveRaw = (unpricedLabels[label] && openActiveByLabel[label] !== undefined && toNumber(openActiveByLabel[label], 0) !== 0)
        ? openActiveByLabel[label]
        : (v.activePnl ?? v.unrealizedPnl ?? (openActiveByLabel[label] !== undefined ? openActiveByLabel[label] : undefined));
      const vActive = stopped
        ? 0
        : (isAuthoritativeTradeList && openList.length === 0 && !holdZero)
          ? 0
          : resolveNonZeroMetric(vActiveRaw, toNumber(pv.activePnl, 0), labelGuard);
      const vRealized = resolveNonZeroMetric(
        v.realizedPnl !== undefined && v.realizedPnl !== null
          ? v.realizedPnl
          : (v.totalPnl !== undefined ? toNumber(v.totalPnl, 0) - toNumber(vActive, 0) : undefined),
        toNumber(pv.realizedPnl, 0),
        labelGuard
      );
      const vTotalCandidate = (labelGuard && (vActive !== toNumber(v.activePnl ?? v.unrealizedPnl, 0) || vRealized !== toNumber(v.realizedPnl, 0)))
        ? vRealized + vActive
        : v.totalPnl;
      const vTotal = resolveNonZeroMetric(vTotalCandidate, toNumber(pv.totalPnl, 0), labelGuard);
      const derivedActiveEst = v.activeEstPnl !== undefined && v.activeEstPnl !== null
        ? v.activeEstPnl
        : (openEstByLabel[label] !== undefined
            ? openEstByLabel[label]
            : (v.totalEstPnlToRealize !== undefined && v.totalEstPnlToRealize !== null
                ? toNumber(v.totalEstPnlToRealize, 0) - toNumber(vRealized, 0)
                : undefined));
      const vActiveEst = openCleared
        ? 0
        : resolveNonZeroMetric(derivedActiveEst, toNumber(pv.activeEstPnl, 0), labelGuard);
      const vTotalEst = openCleared
        ? vRealized
        : resolveNonZeroMetric(v.totalEstPnlToRealize, toNumber(pv.totalEstPnlToRealize, 0), labelGuard);
      nextVariants[label] = {
        activePnl: vActive,
        activeEstPnl: vActiveEst,
        totalEstPnlToRealize: vTotalEst,
        realizedPnl: vRealized,
        totalPnl: vTotal,
        totalRiskPct: openCleared ? 0 : resolveNonZeroMetric(v.totalRiskPct, toNumber(pv.totalRiskPct, 0), labelGuard),
        returnPct: resolveNonZeroMetric(v.returnPct, toNumber(pv.returnPct, 0), labelGuard),
        entryCount: v.entryCount !== undefined ? (labelGuard ? Math.max(toNumber(v.entryCount, 0), toNumber(pv.entryCount, 0)) : toNumber(v.entryCount, 0)) : toNumber(pv.entryCount, 0),
        hitCount: v.hitCount !== undefined ? (labelGuard ? Math.max(toNumber(v.hitCount, 0), toNumber(pv.hitCount, 0)) : toNumber(v.hitCount, 0)) : toNumber(pv.hitCount, 0),
        updatedAt: now,
      };
    }
  }
  if (stopped || (isAuthoritativeTradeList && openList.length === 0 && !holdZero)) {
    for (const label of Object.keys(nextVariants)) {
      const realized = toNumber(nextVariants[label].realizedPnl, toNumber(nextVariants[label].totalPnl, 0));
      nextVariants[label] = {
        ...nextVariants[label],
        activePnl: 0,
        activeEstPnl: 0,
        totalEstPnlToRealize: realized,
        totalRiskPct: 0,
        totalPnl: realized,
      };
    }
  }

  return {
    sessionId: normalizedSid,
    realizedPnl: nextRealizedPnl,
    activePnl: nextActivePnl,
    totalPnl: nextTotalPnl,
    entryCount: nextEntryCount,
    hitCount: nextHitCount,
    totalRiskPct: nextRiskPct,
    totalSlUsed: nextSlUsed,
    totalEstPnlToRealize: nextEstPnl,
    maxRr: nextMaxRr,
    variants: nextVariants,
    trades: nextTrades,
    updatedAt: now,
  };
};

export const resolveVariantStats = (nextStats, currentStats, isResuming = false, options = null) => {
  if (!nextStats || typeof nextStats !== 'object') return currentStats || {};
  if (!currentStats || typeof currentStats !== 'object') return nextStats;
  const merged = { ...currentStats };
  const activeTradesList = Array.isArray(options?.activeTrades) ? options.activeTrades : null;
  const openCountByLabel = activeTradesList ? {} : null;
  const unpricedByLabel = activeTradesList ? {} : null;
  const cachedTradesMap = options?.cachedTrades && typeof options.cachedTrades === 'object' ? options.cachedTrades : null;
  if (activeTradesList) {
    for (let i = 0; i < activeTradesList.length; i++) {
      const t = activeTradesList[i];
      if (!t || (t.status && t.status !== 'OPEN')) continue;
      const lbl = t.strategy_label || options?.baseLabel || 'Momentum Strategy';
      openCountByLabel[lbl] = (openCountByLabel[lbl] || 0) + 1;
      const key = getTradeCacheKey(t);
      const fb = cachedTradesMap ? ((key && cachedTradesMap[key]) || (t.symbol && cachedTradesMap[t.symbol]) || null) : null;
      if (isTradeUnpricedZero(t, fb)) unpricedByLabel[lbl] = true;
    }
  }
  for (const [label, next] of Object.entries(nextStats)) {
    if (!next || typeof next !== 'object') continue;
    const prev = currentStats[label];
    if (!prev || typeof prev !== 'object') {
      merged[label] = next;
      continue;
    }
    const transientRealizedZero = (
      toNumber(next.realizedPnl, 0) === 0 &&
      toNumber(prev.realizedPnl, 0) !== 0 &&
      (next.entryCount === undefined || toNumber(next.entryCount, 0) <= toNumber(prev.entryCount, 0))
    );
    const labelHasUnpricedOpen = Boolean(unpricedByLabel && unpricedByLabel[label]);
    const labelHasOpenTrades = Boolean(openCountByLabel && openCountByLabel[label] > 0);
    const guardLabel = Boolean(isResuming || labelHasUnpricedOpen || (transientRealizedZero && (labelHasOpenTrades || toNumber(next.activeTradeCount, 0) > 0)));
    const nextActive = resolveNonZeroMetric(next.activePnl, prev.activePnl, Boolean(isResuming || labelHasUnpricedOpen));
    const nextUnrealized = resolveNonZeroMetric(next.unrealizedPnl, prev.unrealizedPnl, Boolean(isResuming || labelHasUnpricedOpen));
    const nextRealized = resolveNonZeroMetric(next.realizedPnl, prev.realizedPnl, guardLabel);
    const activeWasRestored = (nextActive !== toNumber(next.activePnl, 0)) || (nextUnrealized !== toNumber(next.unrealizedPnl, 0));
    const realizedWasRestored = nextRealized !== toNumber(next.realizedPnl, 0);
    const effectiveRestoredActive = (next.activePnl !== undefined || prev.activePnl !== undefined)
      ? nextActive
      : nextUnrealized;
    const totalCandidate = (activeWasRestored || realizedWasRestored) && next.totalPnl !== undefined
      ? toNumber(nextRealized, 0) + toNumber(effectiveRestoredActive, 0)
      : next.totalPnl;
    merged[label] = {
      ...prev,
      ...next,
      totalPnl: resolveNonZeroMetric(totalCandidate, prev.totalPnl, guardLabel),
      realizedPnl: nextRealized,
      activePnl: nextActive,
      unrealizedPnl: nextUnrealized,
      returnPct: resolveNonZeroMetric(next.returnPct, prev.returnPct, guardLabel),
      activeEstPnl: resolveNonZeroMetric(next.activeEstPnl, prev.activeEstPnl, Boolean(isResuming || labelHasUnpricedOpen)),
      totalEstPnlToRealize: resolveNonZeroMetric(next.totalEstPnlToRealize, prev.totalEstPnlToRealize, guardLabel),
      totalRiskPct: resolveNonZeroMetric(next.totalRiskPct, prev.totalRiskPct, Boolean(isResuming || labelHasUnpricedOpen)),
      totalSlUsed: resolveNonZeroMetric(next.totalSlUsed, prev.totalSlUsed, Boolean(isResuming || labelHasUnpricedOpen)),
      entryCount: Math.max(toNumber(next.entryCount, 0), guardLabel ? toNumber(prev.entryCount, 0) : 0),
      hitCount: Math.max(toNumber(next.hitCount, 0), guardLabel ? toNumber(prev.hitCount, 0) : 0),
    };
  }
  return merged;
};

const getObjectSource = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});

export const normalizeOpportunity = (o = {}, prev = null) => {
  if (!o || typeof o !== 'object') return null;
  const source = getObjectSource(o);
  const m = toNumber(source.pct ?? source.momentum ?? source.percent_change);
  const rawDir = source.dir ?? source.direction ?? (m >= 0 ? 'long' : 'short');
  const d = String(rawDir ?? (m >= 0 ? 'long' : 'short')).toLowerCase();

  // SEC: Strict property picking and input sanitization to harden against prototype pollution or malformed WebSocket payloads.
  const cleanScore = Math.min(100, Math.max(0, toNumber(source.score, 0)));
  const cleanPrice = Math.max(0, toNumber(source.price, 0));
  const prevPrice = prev ? toNumber(prev.price, cleanPrice) : cleanPrice;
  const priceChanged = prev && (Math.abs(cleanPrice - prevPrice) > 0.0000001 || Math.abs((prev.pct || 0) - m) > 0.0001);
  const parsedLastUpdate = toNumber(source.last_update ?? source.lastUpdate ?? source.ts, 0);
  const effectiveLastUpdate = parsedLastUpdate > 0 ? parsedLastUpdate : (priceChanged ? Date.now() : (prev?.lastUpdate || Date.now()));
  const priceChangeDir = cleanPrice > prevPrice ? 'up' : cleanPrice < prevPrice ? 'down' : (prev?.priceChangeDir || null);

  const res = {
    symbol: String(source.symbol ?? '---').replace(/[^A-Z0-9]/gi, '').substring(0, 20),
    pct: Number.isFinite(m) ? m : 0,
    momentum: Number.isFinite(m) ? m : 0,
    dir: d,
    direction: d,
    vol: Math.max(0, toNumber(source.vol ?? source.volume ?? source.volume_usdt ?? source.volume_24h, 0)),
    score: cleanScore,
    price: cleanPrice,
    prevPrice: prevPrice,
    priceChangeDir: priceChangeDir,
    priceChangeTs: priceChanged ? Date.now() : (prev?.priceChangeTs || 0),
    volume_rank: source.volume_rank ? parseInt(String(source.volume_rank), 10) : undefined,
    candle_count: source.candle_count != null ? toNumber(source.candle_count) : undefined,
    history: Array.isArray(source.history) ? source.history.map(v => toNumber(v)) : undefined,
    ohlc_history: Array.isArray(source.ohlc_history) ? source.ohlc_history.map(c => {
      const candle = getObjectSource(c);
      return {
        time: toNumber(candle.time ?? candle.t),
        open: toNumber(candle.open ?? candle.o),
        high: toNumber(candle.high ?? candle.h),
        low: toNumber(candle.low ?? candle.l),
        close: toNumber(candle.close ?? candle.c),
        volume: toNumber(candle.volume ?? candle.q)
      };
    }) : undefined,
    score_breakdown: source.score_breakdown && typeof source.score_breakdown === 'object' ? {
      momentum: toNumber(source.score_breakdown.momentum),
      volatility: toNumber(source.score_breakdown.volatility),
      trend: toNumber(source.score_breakdown.trend),
      htf_ema_cross: toNumber(source.score_breakdown.htf_ema_cross)
    } : undefined,
    htf_ema_cross_perf: source.htf_ema_cross_perf && typeof source.htf_ema_cross_perf === 'object' ? {
      interval: source.htf_ema_cross_perf.interval,
      avg_profit_pct: toNumber(source.htf_ema_cross_perf.avg_profit_pct),
      avg_peak_rr: toNumber(source.htf_ema_cross_perf.avg_peak_rr),
      win_rate: toNumber(source.htf_ema_cross_perf.win_rate),
      cross_count: toNumber(source.htf_ema_cross_perf.cross_count),
      last_cross_direction: source.htf_ema_cross_perf.last_cross_direction,
      bars_since_cross: source.htf_ema_cross_perf.bars_since_cross != null ? toNumber(source.htf_ema_cross_perf.bars_since_cross) : undefined,
      ema_spread_pct: source.htf_ema_cross_perf.ema_spread_pct != null ? toNumber(source.htf_ema_cross_perf.ema_spread_pct) : undefined,
      move_since_cross_pct: source.htf_ema_cross_perf.move_since_cross_pct != null ? toNumber(source.htf_ema_cross_perf.move_since_cross_pct) : undefined,
      is_converging: source.htf_ema_cross_perf.is_converging,
      freshness_state: source.htf_ema_cross_perf.freshness_state,
      freshness_score: source.htf_ema_cross_perf.freshness_score != null ? toNumber(source.htf_ema_cross_perf.freshness_score) : undefined,
      suitability_score: source.htf_ema_cross_perf.suitability_score != null ? toNumber(source.htf_ema_cross_perf.suitability_score) : undefined,
    } : undefined,
    lastUpdate: effectiveLastUpdate,
    sl_dist_pct: source.sl_dist_pct !== undefined && source.sl_dist_pct !== null ? toNumber(source.sl_dist_pct) : undefined,
    raw_sl_dist_pct: source.raw_sl_dist_pct !== undefined && source.raw_sl_dist_pct !== null ? toNumber(source.raw_sl_dist_pct) : undefined,
    prospect_rr: source.prospect_rr !== undefined && source.prospect_rr !== null ? toNumber(source.prospect_rr) : undefined,
    sl_price: source.sl_price !== undefined && source.sl_price !== null ? toNumber(source.sl_price) : undefined,
    signalResult: source.signalResult && typeof source.signalResult === 'object' ? {
      allFired: !!source.signalResult.allFired,
      firedSignals: Array.isArray(source.signalResult.firedSignals) ? source.signalResult.firedSignals.map(s => String(s)) : [],
      signals: (() => {
        // BOLT OPTIMIZATION: Single-pass for...in loop avoids transient Object.entries() array allocations and repeated property lookups on high-frequency scanner ticks
        const rawSignals = source.signalResult.signals || source.signalResult.details;
        const signalsObj = {};
        if (rawSignals && typeof rawSignals === 'object') {
          for (const key in rawSignals) {
            if (Object.prototype.hasOwnProperty.call(rawSignals, key)) {
              const s = rawSignals[key];
              if (!s || typeof s !== 'object') continue;
              signalsObj[key] = {
                ...s,
                label: String(s.label || key),
                value: toNumber(s.value),
                threshold: toNumber(s.threshold),
                unit: String(s.unit || ''),
                fired: !!s.fired,
                active: s.active !== false,
                remaining_delay: toNumber(s.remaining_delay),
                config_delay: toNumber(s.config_delay),
                insufficientData: !!s.insufficientData,
                evaluated_at_ms: s.evaluated_at_ms ? toNumber(s.evaluated_at_ms) : undefined,
                streak_start_ts: s.streak_start_ts ? toNumber(s.streak_start_ts) : undefined,
                streak_end_ts: s.streak_end_ts ? toNumber(s.streak_end_ts) : undefined,
                slPrice: s.slPrice ? toNumber(s.slPrice) : undefined,
                pattern_low: s.pattern_low ? toNumber(s.pattern_low) : undefined,
                pattern_high: s.pattern_high ? toNumber(s.pattern_high) : undefined,
                body_low: s.body_low ? toNumber(s.body_low) : undefined,
                body_high: s.body_high ? toNumber(s.body_high) : undefined
              };
            }
          }
        }
        return signalsObj;
      })(),
      reason: String(source.signalResult.reason || '').substring(0, 200)
    } : undefined
  };

  // DEBUG: Track state inconsistencies where logic says "satisfied" but data shows 0 signals
  if (res.signalResult?.allFired && res.signalResult.firedSignals.length === 0) {
    console.warn(`[Normalization Warning] ${res.symbol}: Condition satisfied but firedSignals is empty. Check backend signal detail resolution.`);
  }

  // BOLT OPTIMIZATION: fingerprint-gated reference reuse.
  // Scanner broadcasts arrive more frequently than trade ticks, and the previous implementation
  // allocated a brand-new object on every broadcast, defeating React.memo on ScannerRow. We now
  // compute a cheap fingerprint over the display-relevant fields and reuse the previous object
  // reference when nothing meaningful changed, so unchanged rows skip re-rendering.
  // Heavy chart history stays outside the fingerprint. Compact score and signal digests are included
  // because they drive visible scanner rows and Rules condition widgets.
  const sig = res.signalResult;
  const sigDetailsDigest = sig?.signals
    ? Object.keys(sig.signals).sort().map(key => {
        const detail = sig.signals[key];
        const mf = detail.macd_filter;
        const mfDigest = mf ? `${mf.histogram ?? ''}:${mf.aligned ? 1 : 0}:${mf.rejected ? 1 : 0}` : '';
        return `${key}:${detail.value}:${detail.threshold}:${detail.fired ? 1 : 0}:${detail.active ? 1 : 0}:${detail.rejected ? 1 : 0}:${detail.insufficientData ? 1 : 0}:${detail.status || ''}:${detail.description || ''}:${detail.live_price ?? ''}:${detail.closed_value ?? ''}:${detail.ref_high ?? ''}:${detail.ref_low ?? ''}:${detail.breakout_level ?? ''}:${detail.expansion_cap ?? ''}:${detail.candle_confirm_state || ''}:${mfDigest}`;
      }).join('|')
    : '';
  const sigDigest = sig ? `${sig.allFired ? 1 : 0}|${(sig.firedSignals || []).join(',')}|${sig.reason}|${sigDetailsDigest}` : '';
  const sb = res.score_breakdown;
  const sbDigest = sb ? `${sb.momentum}:${sb.volatility}:${sb.trend}:${sb.htf_ema_cross || 0}` : '';
  const hp = res.htf_ema_cross_perf;
  const hpDigest = hp ? `${hp.freshness_state || ''}:${hp.suitability_score ?? ''}:${hp.bars_since_cross ?? ''}` : '';
  const f = `${res.symbol}:${res.pct}:${res.momentum}:${res.dir}:${res.vol}:${res.score}:${res.price}:${res.volume_rank}:${res.sl_dist_pct ?? ''}:${res.raw_sl_dist_pct ?? ''}:${res.prospect_rr ?? ''}:${sbDigest}:${hpDigest}:${sigDigest}`;
  if (prev && prev._fingerprint === f && !o._delta && !o._thin) {
    return prev;
  }

  res._fingerprint = f;
  if (prev) {
    if (res.candle_count == null && prev.candle_count != null) res.candle_count = prev.candle_count;
    if (!res.history || res.history.length === 0) res.history = prev.history;
    if (!res.ohlc_history || res.ohlc_history.length === 0) res.ohlc_history = prev.ohlc_history;
    if (!res.score_breakdown) res.score_breakdown = prev.score_breakdown;
    if (!res.signalResult) res.signalResult = prev.signalResult;
    if (res.sl_dist_pct === undefined && prev.sl_dist_pct !== undefined) res.sl_dist_pct = prev.sl_dist_pct;
    if (res.raw_sl_dist_pct === undefined && prev.raw_sl_dist_pct !== undefined) res.raw_sl_dist_pct = prev.raw_sl_dist_pct;
    if (res.prospect_rr === undefined && prev.prospect_rr !== undefined) res.prospect_rr = prev.prospect_rr;
    if (res.sl_price === undefined && prev.sl_price !== undefined) res.sl_price = prev.sl_price;
  }
  return res;
}

export const normalizeTrade = (t = {}, pt = null, isResuming = false) => {
  if (!t || typeof t !== 'object') return null;
  const p = pt || {};

  // BOLT: Parse signal status from compressed JSON if present in tick
  let sigStatus = t.exit_signals_status;
  if (!sigStatus && t._sig_json) {
    try { sigStatus = JSON.parse(t._sig_json); } catch (e) {}
  }

  const isTerminal = (t.status !== undefined && t.status !== 'OPEN') || (p.status !== undefined && p.status !== 'OPEN');
  const isMetricResuming = isResuming && !isTerminal;

  const f = `${t.pnl}:${t.rr}:${t.current_price}:${t.sl_price}:${t.close_blocked}:${t.illiquid_blocked}:${t.qty}:${t.max_rr_achieved}`;
  if (p._fingerprint === f && !t._delta && !t._thin && !t._sig_json) return p;
  if (t._delta || t._thin) {
    const ep = toNumber(t.entry_price ?? p.entry_price);
    const cp = toNumber(t.current_price ?? p.current_price ?? ep, ep);
    const isLong = (t.direction ?? p.direction ?? '').toString().toUpperCase() === 'LONG';
    const calculatedPnlPct = ep > 0 ? ((cp - ep) / ep) * 100 * (isLong ? 1 : -1) : 0;

    // BOLT OPTIMIZATION: Pre-calculate exit_ts_ms and entry_ts_ms to avoid redundant parsing inside sort comparators and analytics.
    const exit_ts = t.exit_ts ?? p.exit_ts;
    const entry_ts = t.entry_ts ?? p.entry_ts;
    const createdAt = t.createdAt ?? p.createdAt;
    const exit_ts_ms = exit_ts ? new Date(exit_ts).getTime() : (createdAt ? new Date(createdAt).getTime() : 0);
    const entry_ts_ms = entry_ts ? new Date(entry_ts).getTime() : (createdAt ? new Date(createdAt).getTime() : 0);

    const unpricedIncoming = !isTerminal && isTradeUnpricedZero(t) && toNumber(p.pnl, 0) !== 0;
    const unpricedThinIncoming = !isTerminal && !unpricedIncoming && t.entry_price == null && ep > 0 && isTradeUnpricedZero(t, p) && toNumber(p.pnl, 0) !== 0;
    const holdTradeMetrics = isMetricResuming || unpricedIncoming || unpricedThinIncoming;
    const isSameOpenTrade = !isTerminal && Boolean(p && ((t.id && p.id && t.id === p.id) || (t.symbol && p.symbol && t.symbol === p.symbol && (!t.entry_ts || !p.entry_ts || t.entry_ts === p.entry_ts))));

    const rawPnl = t.pnl !== undefined ? toNumber(t.pnl) : p.pnl;
    const pnl = resolveNonZeroMetric(rawPnl, p.pnl, holdTradeMetrics);

    const rawPnlPct = t.pnl_pct != null ? toNumber(t.pnl_pct) : (p.pnl_pct != null ? toNumber(p.pnl_pct) : calculatedPnlPct);
    const pnl_pct = resolveNonZeroMetric(rawPnlPct, toNumber(p.pnl_pct, 0), holdTradeMetrics);

    const rawRr = t.rr !== undefined ? toNumber(t.rr) : p.rr;
    const rr = resolveNonZeroMetric(rawRr, p.rr, holdTradeMetrics);

    const rawMaxRr = (t.max_rr !== undefined && t.max_rr !== null) ? toNumber(t.max_rr) : (t.max_rr_achieved !== undefined ? toNumber(t.max_rr_achieved) : p.max_rr);
    const resolvedMaxRr = resolveNonZeroMetric(rawMaxRr, p.max_rr, holdTradeMetrics);
    const prevMaxRr = toNumber(p.max_rr ?? p.max_rr_achieved, 0);
    const max_rr = isSameOpenTrade && prevMaxRr > 0 ? Math.max(toNumber(resolvedMaxRr, 0), prevMaxRr) : resolvedMaxRr;

    const rawMaxRrAchieved = (t.max_rr_achieved !== undefined && t.max_rr_achieved !== null) ? toNumber(t.max_rr_achieved) : (t.max_rr !== undefined ? toNumber(t.max_rr) : p.max_rr_achieved);
    const resolvedMaxRrAchieved = resolveNonZeroMetric(rawMaxRrAchieved, p.max_rr_achieved, holdTradeMetrics);
    const max_rr_achieved = isSameOpenTrade && prevMaxRr > 0 ? Math.max(toNumber(resolvedMaxRrAchieved, 0), prevMaxRr) : resolvedMaxRrAchieved;

    const rawEstPnl = t.est_pnl_to_realize !== undefined ? toNumber(t.est_pnl_to_realize) : p.est_pnl_to_realize;
    const est_pnl_to_realize = resolveNonZeroMetric(rawEstPnl, p.est_pnl_to_realize, holdTradeMetrics);

    const rawExitRr = t.exit_rr != null ? toNumber(t.exit_rr) : p.exit_rr;
    const exit_rr = resolveNonZeroMetric(rawExitRr, p.exit_rr, holdTradeMetrics);

    const rawMinRr = t.min_rr_achieved != null ? toNumber(t.min_rr_achieved) : p.min_rr_achieved;
    const resolvedMinRr = resolveNonZeroMetric(rawMinRr, p.min_rr_achieved, holdTradeMetrics);
    const prevMinRr = toNumber(p.min_rr_achieved, 0);
    const min_rr_achieved = isSameOpenTrade && prevMinRr < 0 ? Math.min(toNumber(resolvedMinRr, 0), prevMinRr) : resolvedMinRr;

    const resolvedCurrentPrice = (holdTradeMetrics && unpricedIncoming && toNumber(p.current_price, 0) > 0)
      ? toNumber(p.current_price, 0)
      : (holdTradeMetrics && unpricedThinIncoming && toNumber(p.current_price, 0) > 0)
        ? toNumber(p.current_price, 0)
        : (t.current_price != null ? toNumber(t.current_price) : p.current_price);

    return {
      ...p, ...t,
      pnl,
      pnl_pct,
      rr,
      current_price: resolvedCurrentPrice,
      sl_price: t.sl_price != null ? toNumber(t.sl_price) : p.sl_price,
      current_sl: t.current_sl != null ? toNumber(t.current_sl) : (t.sl_price != null ? toNumber(t.sl_price) : p.current_sl),
      max_rr,
      max_rr_achieved,
      est_pnl_to_realize,
      est_pnl_source: t.est_pnl_source !== undefined ? t.est_pnl_source : p.est_pnl_source,
      exit_rr,
      min_rr_achieved,
      time_to_mae_ms: t.time_to_mae_ms != null ? toNumber(t.time_to_mae_ms, null) : (p.time_to_mae_ms ?? null),
      time_to_mfe_ms: t.time_to_mfe_ms != null ? toNumber(t.time_to_mfe_ms, null) : (p.time_to_mfe_ms ?? null),
      entry_price: t.entry_price != null ? toNumber(t.entry_price) : p.entry_price,
      qty: t.qty != null ? toNumber(t.qty) : p.qty,
      exit_signals_status: sigStatus || p.exit_signals_status || {},
      strategy_config: t.strategy_config || p.strategy_config,
      entry_signal_snapshot: t.entry_signal_snapshot || p.entry_signal_snapshot,
      live_rr_sequence: t.live_rr_sequence || p.live_rr_sequence,
      exit_rr_sequence: t.exit_rr_sequence || p.exit_rr_sequence,
      sl_adjustments: t.sl_adjustments || p.sl_adjustments,
      active_trade_events: t.active_trade_events || p.active_trade_events || [],
      exit_signal_logic: t.exit_signal_logic || p.exit_signal_logic,
      tp_mode: t.tp_mode || p.tp_mode,
      tp_ratio: t.tp_ratio != null ? toNumber(t.tp_ratio) : p.tp_ratio,
      mark_price: t.mark_price != null ? toNumber(t.mark_price) : p.mark_price,
      last_price: t.last_price != null ? toNumber(t.last_price) : p.last_price,
      realized_fee: t.realized_fee != null ? toNumber(t.realized_fee) : p.realized_fee,
      funding_fee: t.funding_fee != null ? toNumber(t.funding_fee) : p.funding_fee,
      risk_usdt: t.risk_usdt != null ? toNumber(t.risk_usdt) : p.risk_usdt,
      initial_risk_usdt: t.initial_risk_usdt != null ? toNumber(t.initial_risk_usdt) : p.initial_risk_usdt,
      entry_daily_change_pct: t.entry_daily_change_pct != null ? toNumber(t.entry_daily_change_pct) : p.entry_daily_change_pct,
      martingale_multiplier: t.martingale_multiplier != null ? toNumber(t.martingale_multiplier) : p.martingale_multiplier,
      is_reconciliation: t.is_reconciliation ?? p.is_reconciliation,
      exit_estimation: t.exit_estimation !== undefined ? t.exit_estimation : p.exit_estimation,
      exit_ts_ms,
      entry_ts_ms
    };
  }
  const ep = toNumber(t.entry_price ?? t.entry ?? p.entry_price);
  const cp = toNumber(t.current_price ?? t.current ?? p.current_price ?? t.exit_price ?? ep, ep);
  const isLong = (t.direction ?? t.side ?? p.direction ?? '').toString().toUpperCase() === 'LONG';
  const calculatedPnlPct = ep > 0 ? ((cp - ep) / ep) * 100 * (isLong ? 1 : -1) : 0;
  const pnlPct = t.pnl_pct != null ? toNumber(t.pnl_pct) : (p.pnl_pct != null ? toNumber(p.pnl_pct) : calculatedPnlPct);

  // BOLT OPTIMIZATION: Pre-calculate exit_ts_ms and entry_ts_ms to avoid redundant parsing inside sort comparators and analytics.
  const exit_ts = t.exit_ts ?? p.exit_ts;
  const entry_ts = t.entry_ts ?? p.entry_ts;
  const createdAt = t.createdAt ?? p.createdAt;
  const exit_ts_ms = exit_ts ? new Date(exit_ts).getTime() : (createdAt ? new Date(createdAt).getTime() : 0);
  const entry_ts_ms = entry_ts ? new Date(entry_ts).getTime() : (createdAt ? new Date(createdAt).getTime() : 0);

  const unpricedIncoming = !isTerminal && isTradeUnpricedZero(t) && toNumber(p.pnl, 0) !== 0;
  const unpricedThinIncoming = !isTerminal && !unpricedIncoming && t.entry_price == null && ep > 0 && isTradeUnpricedZero(t, p) && toNumber(p.pnl, 0) !== 0;
  const holdTradeMetrics = isMetricResuming || unpricedIncoming || unpricedThinIncoming;
  const isSameOpenTrade = !isTerminal && Boolean(p && ((t.id && p.id && t.id === p.id) || (t.symbol && p.symbol && t.symbol === p.symbol && (!t.entry_ts || !p.entry_ts || t.entry_ts === p.entry_ts))));
  const resolvedCp = (holdTradeMetrics && (unpricedIncoming || unpricedThinIncoming) && toNumber(p.current_price, 0) > 0)
    ? toNumber(p.current_price, 0)
    : cp;
  const resolvedPnlPct = resolveNonZeroMetric(pnlPct, toNumber(p.pnl_pct, 0), holdTradeMetrics);

  const rawPnl = t.pnl != null ? toNumber(t.pnl) : p.pnl ?? 0;
  const pnl = resolveNonZeroMetric(rawPnl, p.pnl ?? 0, holdTradeMetrics);

  const rawRr = t.rr != null ? toNumber(t.rr) : p.rr ?? 0;
  const rr = resolveNonZeroMetric(rawRr, p.rr ?? 0, holdTradeMetrics);

  const maxRrVal = toNumber(t.max_rr ?? t.max_rr_achieved ?? p.max_rr ?? p.max_rr_achieved ?? 0);
  const resolvedMaxRrFull = resolveNonZeroMetric(maxRrVal, p.max_rr ?? p.max_rr_achieved ?? 0, holdTradeMetrics);
  const prevMaxRrFull = toNumber(p.max_rr ?? p.max_rr_achieved, 0);
  const max_rr = isSameOpenTrade && prevMaxRrFull > 0 ? Math.max(toNumber(resolvedMaxRrFull, 0), prevMaxRrFull) : resolvedMaxRrFull;

  const rawEstPnl = t.est_pnl_to_realize != null ? toNumber(t.est_pnl_to_realize) : p.est_pnl_to_realize ?? 0;
  const est_pnl_to_realize = resolveNonZeroMetric(rawEstPnl, p.est_pnl_to_realize ?? 0, holdTradeMetrics);

  const rawExitRr = t.exit_rr != null ? toNumber(t.exit_rr) : p.exit_rr ?? 0;
  const exit_rr = resolveNonZeroMetric(rawExitRr, p.exit_rr ?? 0, holdTradeMetrics);

  const rawMinRr = t.min_rr_achieved != null ? toNumber(t.min_rr_achieved) : p.min_rr_achieved ?? 0;
  const resolvedMinRrFull = resolveNonZeroMetric(rawMinRr, p.min_rr_achieved ?? 0, holdTradeMetrics);
  const prevMinRrFull = toNumber(p.min_rr_achieved, 0);
  const min_rr_achieved = isSameOpenTrade && prevMinRrFull < 0 ? Math.min(toNumber(resolvedMinRrFull, 0), prevMinRrFull) : resolvedMinRrFull;

  const rawTradingMode = t.trading_mode ?? t.tradingMode ?? p.trading_mode ?? p.tradingMode;
  const resolvedPaperMode = t.paper_mode ?? t.paperMode ?? p.paper_mode ?? p.paperMode ?? (rawTradingMode ? rawTradingMode === 'paper' : true);
  const resolvedTradingMode = rawTradingMode || (resolvedPaperMode ? 'paper' : 'live');

  return {
    ...t,
    symbol: t.symbol ?? p.symbol ?? '---',
    strategy_label: t.strategy_label ?? p.strategy_label ?? 'Momentum Strategy',
    direction: (t.direction ?? t.side ?? p.direction ?? '').toString().toUpperCase(),
    entry_price: ep,
    current_price: resolvedCp,
    sl_price: toNumber(t.sl_price ?? t.current_sl ?? t.sl ?? t.initial_sl ?? p.sl_price),
    current_sl: toNumber(t.current_sl ?? t.sl_price ?? t.sl ?? t.initial_sl ?? p.current_sl ?? p.sl_price),
    initial_sl: toNumber(t.initial_sl ?? t.sl_price ?? t.sl ?? p.initial_sl),
    tp_price: t.tp_price == null && t.tp == null ? p.tp_price ?? null : toNumber(t.tp_price ?? t.tp),
    pnl,
    pnl_pct: resolvedPnlPct,
    rr,
    max_rr,
    est_pnl_to_realize,
    est_pnl_source: t.est_pnl_source ?? p.est_pnl_source ?? 'sl',
    exit_rr,
    min_rr_achieved,
    time_to_mae_ms: t.time_to_mae_ms != null ? toNumber(t.time_to_mae_ms, null) : (p.time_to_mae_ms ?? null),
    time_to_mfe_ms: t.time_to_mfe_ms != null ? toNumber(t.time_to_mfe_ms, null) : (p.time_to_mfe_ms ?? null),
    realized_fee: t.realized_fee != null ? toNumber(t.realized_fee) : (p.realized_fee != null ? toNumber(p.realized_fee) : 0),
    funding_fee: t.funding_fee != null ? toNumber(t.funding_fee) : (p.funding_fee != null ? toNumber(p.funding_fee) : 0),
    risk_usdt: t.risk_usdt != null ? toNumber(t.risk_usdt) : (p.risk_usdt != null ? toNumber(p.risk_usdt) : 0),
    initial_risk_usdt: t.initial_risk_usdt != null ? toNumber(t.initial_risk_usdt) : (p.initial_risk_usdt != null ? toNumber(p.initial_risk_usdt) : (t.risk_usdt != null ? toNumber(t.risk_usdt) : undefined)),
    entry_daily_change_pct: t.entry_daily_change_pct != null ? toNumber(t.entry_daily_change_pct) : (p.entry_daily_change_pct != null ? toNumber(p.entry_daily_change_pct) : 0),
    mark_price: t.mark_price != null ? toNumber(t.mark_price) : (p.mark_price != null ? toNumber(p.mark_price) : undefined),
    last_price: t.last_price != null ? toNumber(t.last_price) : (p.last_price != null ? toNumber(p.last_price) : undefined),
    rr_sequence_index: t.rr_sequence_index != null ? toNumber(t.rr_sequence_index, -1) : p.rr_sequence_index,
    entry_signal_confidence: t.entry_signal_confidence != null ? toNumber(t.entry_signal_confidence) : p.entry_signal_confidence,
    martingale_multiplier: t.martingale_multiplier != null ? toNumber(t.martingale_multiplier, 1) : p.martingale_multiplier,
    live_rr_sequence: t.live_rr_sequence || p.live_rr_sequence || [],
    exit_rr_sequence: t.exit_rr_sequence || p.exit_rr_sequence || [],
    tp_mode: t.tp_mode || p.tp_mode || (t.tp_price == null && t.tp == null ? 'exp_rr_seq' : 'fixed'),
    tp_ratio: (t.tp_ratio != null) ? toNumber(t.tp_ratio, 2) : p.tp_ratio ?? 0,
    sl_adjustments: t.sl_adjustments || p.sl_adjustments || [],
    active_trade_events: t.active_trade_events || p.active_trade_events || [],
    exit_reason: t.exit_reason ?? p.exit_reason,
    exit_price: t.exit_price == null ? (p.exit_price == null ? undefined : toNumber(p.exit_price)) : toNumber(t.exit_price),
    paper_mode: resolvedPaperMode,
    trading_mode: resolvedTradingMode,
    qty: toNumber(t.qty ?? t.quantity ?? p.qty ?? 0),
    max_rr_achieved: max_rr,
    exit_signals_status: sigStatus || p.exit_signals_status || {},
    strategy_config: t.strategy_config || p.strategy_config,
    entry_signal_snapshot: t.entry_signal_snapshot || p.entry_signal_snapshot,
    exit_estimation: t.exit_estimation !== undefined ? t.exit_estimation : p.exit_estimation,
    _fingerprint: f,
    exit_ts_ms,
    entry_ts_ms
  };
}

const ATOMIC_CONFIG_MAP_KEYS = new Set([
  'signal_params',
  'exit_signal_delays',
  'exit_signal_actions',
  'signal_timeframes',
  'scanner_weights',
  'backtest_config',
]);

export const mergeConfigObjects = (target, source) => {
  if (!source || typeof source !== 'object' || Array.isArray(source)) return source;
  if (!target || typeof target !== 'object' || Array.isArray(target)) return source;

  const output = { ...target };
  Object.keys(source).forEach(key => {
    const srcVal = source[key];
    if (srcVal && typeof srcVal === 'object' && !Array.isArray(srcVal)) {
      if (ATOMIC_CONFIG_MAP_KEYS.has(key)) {
        // Atomic map replacement so deleted keys inside parameter/delay/timeframe maps never resurrect
        output[key] = { ...srcVal };
      } else if (key in target && target[key] && typeof target[key] === 'object' && !Array.isArray(target[key])) {
        output[key] = mergeConfigObjects(target[key], srcVal);
      } else {
        output[key] = mergeConfigObjects({}, srcVal);
      }
    } else {
      output[key] = srcVal;
    }
  });
  return output;
};

const deepMerge = mergeConfigObjects;

export const resolveVariantConfig = (config, strategyLabel) => {
  if (!config) return {};
  if (!strategyLabel) return config;
  const idx = config.strategy_variants?.findIndex(v => v.strategy_label === strategyLabel);
  return (idx !== -1 && idx !== undefined)
    ? { ...config, ...config.strategy_variants[idx] }
    : config;
};

export const normalizeLog = (l = {}) => {
  if (!l || typeof l !== 'object') return null;
  const source = getObjectSource(l);
  const lv = (source.level ?? source.lv ?? 'info').toString().toLowerCase();
  const m = (source.msg ?? source.message ?? '').toString().trim();
  const rawTs = source.ts || source.timestamp;
  let ts_ms = source.ts_ms;
  if (!ts_ms) {
    if (rawTs) {
      const parsed = typeof rawTs === 'number' ? rawTs : new Date(rawTs).getTime();
      ts_ms = Number.isNaN(parsed) ? Date.now() : parsed;
    } else {
      ts_ms = Date.now();
    }
  }
  const formattedTs = rawTs || new Date(ts_ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const dedupKey = `${formattedTs}::${m}`;
  return {
    ...source,
    id: source.id || `log-${ts_ms}-${m.slice(0, 32).replace(/[^a-zA-Z0-9]/g, '_')}`,
    dedupKey,
    ts: formattedTs,
    ts_ms,
    level: ['info', 'warn', 'error'].includes(lv) ? lv : 'info',
    msg: m
  };
};

const UDS_BALANCE_REASONS = [
  'FUNDING_FEE',
  'REALIZED_PNL',
  'RECONCILIATION',
  'EXCHANGE_SYNC',
  'LIQUIDATION',
  'MARGIN_CALL',
  'DEPOSIT',
  'WITHDRAW',
  'COMMISSION',
  'TRANSFER',
  'ORDER',
];

export const extractUdsBalanceReasonFromMessage = (msg) => {
  if (typeof msg !== 'string' || !msg) return null;
  if (!msg.includes('Reason:') && !msg.includes('[UDS]') && !msg.includes('[Reconciliation]')) return null;

  const explicitMatch = msg.match(/Reason:\s*([A-Z0-9_]+)/i);
  if (explicitMatch && explicitMatch[1]) {
    const token = explicitMatch[1].toUpperCase();
    for (const known of UDS_BALANCE_REASONS) {
      if (token === known || token.startsWith(known)) {
        return known;
      }
    }
  }

  const upper = msg.toUpperCase();
  for (const known of UDS_BALANCE_REASONS) {
    const pattern = new RegExp(`\\b${known}\\b`);
    if (pattern.test(upper)) {
      return known;
    }
  }
  return null;
};

export const extractUdsBalanceFromLogs = (logs = [], prevReason = null, prevTs = null) => {
  let reason = prevReason ?? null;
  let ts = prevTs ?? null;
  if (!Array.isArray(logs) || logs.length === 0) {
    return { reason, ts };
  }

  for (let i = 0; i < logs.length; i++) {
    const log = logs[i];
    if (!log) continue;
    const matched = extractUdsBalanceReasonFromMessage(log.msg || log.message || '');
    if (!matched) continue;
    const rawTs = Number(log.ts_ms) || (log.ts ? new Date(log.ts).getTime() : 0);
    const logTs = Number.isFinite(rawTs) && rawTs > 0 ? rawTs : Date.now();
    if (!ts || !Number.isFinite(ts) || logTs >= ts) {
      reason = matched;
      ts = logTs;
    }
  }

  return { reason, ts };
};

const defaultConfig = {
  paper_mode: true,
  strategy_label: 'Momentum Strategy',
  strategy_variants: [],
  max_total_risk_pct: CONFIG_LIMITS.MAX_TOTAL_RISK_DEFAULT,
  total_sl_guard_usdt: CONFIG_LIMITS.TOTAL_SL_GUARD_DEFAULT,
  scan_interval: '5m',
  scan_pct_threshold: 2.0,
  scan_lookback: 3,
  scan_min_volume_usdt: 500000,
  scan_mode: 'interval',
  scan_window_duration_sec: 90,
  scan_check_interval_sec: 5,
  entry_side: 'both',
  symbols: [],
  watchlist_max_symbols: 0, // 0 = unlimited, or 1, 2, 3, 5, 10
  watchlist_auto_rotate: false,
  watchlist_rotate_interval_min: 15,
  watchlist_locked: false,
  watchlist_min_score: 75,
  watchlist_last_rotated_ts: 0,
  watchlist_rotate_mode: 'score',
  watchlist_htf_freshness_filter: 'non_stale',
  watchlist_htf_direction_filter: 'all',
  watchlist_htf_min_score: 55,
  htf_ema_cross_prefer_fresh: true,
  htf_ema_cross_max_bars: 6,
  htf_ema_cross_catalog_enabled: false,
  watchlist_size: CONFIG_LIMITS.WATCHLIST_DEFAULT,
  watchlist_offset: 0,
  discovery_mode: 'abs_change_pct',
  macd_watchlist_ranking_enabled: false,
  macd_watchlist_interval: 'default',
  macd_watchlist_mode: 'all',
  macd_watchlist_min_score: 55,
  macd_watchlist_pivot_window: 3,
  macd_watchlist_follow_direction: true,
  macd_watchlist_require_pattern: false,
  enabled_signals: ['momentum_pct'],
  signal_logic: 'all',
  required_signals: [],
  tp_mode: 'fixed',
  tp_ratio: CONFIG_LIMITS.TP_RATIO_DEFAULT,
  live_rr_sequence: [1, 2, 4],
  exit_rr_sequence: [0, 1, 2],
  sl_type: 'pct',
  sl_distance_pct: CONFIG_LIMITS.SL_DISTANCE_DEFAULT,
  sl_lookback_timeframe: '5m',
  sl_lookback_period: 5,
  sl_include_forming_candle: false,
  sl_min_pct: 0.3,
  sl_max_pct: 3,
  trading_mode: selectedEngine || localStorage.getItem('global_trading_mode') || 'paper',
  risk_pct_per_trade: CONFIG_LIMITS.RISK_PER_TRADE_DEFAULT,
  risk_scaling_mode: 'fixed',
  adaptive_scale_max_total_risk: true,
  martingale_enabled: false,
  martingale_multiplier: 2.0,
  martingale_reset_threshold_pct: 4.0,
  martingale_max_steps: 3,
  martingale_post_reset_behavior: 'wait',
  anti_martingale_multiplier: 1.35,
  anti_martingale_max_steps: 3,
  anti_martingale_max_risk_pct: 4.0,
  cold_throttle_step_factor: 0.75,
  cold_throttle_min_multiplier: 0.35,
  cold_throttle_recovery_wins: 2,
  regime_window_trades: 20,
  regime_pf_boost_threshold: 1.6,
  regime_pf_cut_threshold: 1.0,
  regime_wr_boost_pct: 50,
  regime_boost_multiplier: 1.35,
  regime_throttle_multiplier: 0.4,
  regime_max_risk_pct: 4.0,
  kelly_fraction: 0.25,
  kelly_window_trades: 30,
  kelly_min_risk_pct: 0.25,
  kelly_max_risk_pct: 4.0,
  max_open_trades: CONFIG_LIMITS.MAX_OPEN_TRADES_DEFAULT,
  max_trades_per_period: 10,
  trades_period_min: 60,
  max_trades_24h: CONFIG_LIMITS.MAX_TRADES_24H_DEFAULT,
  min_trade_interval_min: CONFIG_LIMITS.MIN_TRADE_INTERVAL_DEFAULT,
  trades_jitter_pct: CONFIG_LIMITS.TRADES_JITTER_DEFAULT,
  frequency_shaping_enabled: false,
  frequency_tod_integration: false,
  paper_starting_balance: CONFIG_LIMITS.PAPER_STARTING_BALANCE_DEFAULT,
  testnet_starting_balance: 10000.0,
  live_starting_balance: CONFIG_LIMITS.LIVE_STARTING_BALANCE_DEFAULT,
  hot_loop_interval_ms: CONFIG_LIMITS.HOT_LOOP_DEFAULT,
  main_loop_interval_ms: CONFIG_LIMITS.MAIN_LOOP_DEFAULT,
  slippage_warning_threshold: CONFIG_LIMITS.SLIPPAGE_THRESHOLD_DEFAULT || 0.001,
  max_fee_drag_pct: 5,
  auto_scale_min_notional: true,
  hibernation_mode: 'adaptive',
  debug_mode: typeof localStorage !== 'undefined' && localStorage.getItem('global_debug_mode') === 'true',
  smart_watchlist_enabled: false,
  smart_watchlist_sensitivity: 0.7,
  trailing_stop_enabled: false,
  trailing_stop_type: 'pct',
  trailing_execution_mode: 'local',
  trailing_stop_distance_pct: 1.0,
  trailing_stop_rr: 1.0,
  release_risk_on_est_pnl_be: false,
  release_risk_est_pnl_mode: 'usdt',
  release_risk_est_pnl_min_usdt: 0,
  release_risk_est_pnl_min_rr: 0,
  scanner_weights: {
    momentum: 0.5,
    volatility: 0.3,
    trend: 0.2
  },
  sl_out_of_bounds_action: 'clamp',
  log_retention_days: 7,
  trade_retention_days: 30,
};

  const snapshotPaperDefault = getSelectedEngine() === 'live' ? false : true;
const SNAPSHOT_STATE_KEYS = [
  'sessionActive', 'sessionPaused', 'pausedStrategies', 'strategyGateStates', 'strategyId',
  'balance', 'totalPnl', 'realizedPnl', 'activePnl', 'lastKnownPnl',
  'totalRiskPct', 'totalSlUsed', 'totalEstPnlToRealize',
  'activeTrades', 'logs', 'scannerResults', 'variantScannerResults', 'variantStats', 'activeWindows',
  'tradeHistory', 'sessionTradeHistory', 'sessionTradeHistoryId',
  'tradeHistoryCounts', 'sessionTradeHistoryCounts', 'lifetimeAnalytics',
  'gateState', 'gateReason', 'nextSlotTs', 'hibernating', 'hibernationMode',
  'isAdaptiveTightened', 'agreementRequired', 'tradfiAgreementRequired',
  'scannerPaused', 'lastScanTs', 'nextScanTs', 'scanIntervalMs', 'lastAuthoritativeUpdateTs',
  'sessionList', 'sessionListCounts', 'statusLastSession', 'monitoring', 'isEcoMode', 'analytics',
  'lastUdsBalanceReason', 'lastUdsBalanceTs', 'apiStatus',
  'tradesInPeriod', 'maxTradesPeriod', 'tradesIn24h', 'maxTrades24h',
  'effectivePeriodMs', 'jitterFactor', 'entryCount', 'hitCount', 'stats', 'alerts',
  'initialStatusLoaded', 'isSyncing', 'isSyncingOnResume', 'configSyncing',
  'sessionsLoading', 'historyLoading', 'analyticsLoading',
  'rateLimit', 'rateLimitLastSync', 'config', 'lastLocalConfigEditTs',
];

const extractEngineSnapshot = (state) => {
  const snap = {};
  for (let i = 0; i < SNAPSHOT_STATE_KEYS.length; i++) {
    const k = SNAPSHOT_STATE_KEYS[i];
    snap[k] = state[k];
  }
  snap._snapshotTs = Date.now();
  return snap;
};

const readPersistedEngineState = (mode) => {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(engineStorageKey('momentum_trading_store', mode));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed.state === 'object' ? parsed.state : null;
  } catch (_) {
    return null;
  }
};

const buildBaseEngineSnapshot = (mode) => {
  const p = readPersistedEngineState(mode);
  const modeDefaultConfig = {
    ...defaultConfig,
    trading_mode: mode || defaultConfig.trading_mode,
    paper_mode: mode ? mode === 'paper' : snapshotPaperDefault,
  };
  const cfg = p?.config && typeof p.config === 'object' && !Array.isArray(p.config)
    ? { ...modeDefaultConfig, ...p.config, trading_mode: mode || p.config.trading_mode || modeDefaultConfig.trading_mode, paper_mode: mode ? mode === 'paper' : (p.config.paper_mode ?? modeDefaultConfig.paper_mode) }
    : modeDefaultConfig;
  const sid = p?.strategyId ?? null;
  const active = Boolean(p?.sessionActive);
  const rawCache = p?.lastKnownPnl && typeof p.lastKnownPnl === 'object'
    ? p.lastKnownPnl
    : createEmptyLastKnownPnl(sid);
  const hydratedCache = {
    ...createEmptyLastKnownPnl(sid),
    ...rawCache,
    variants: rawCache.variants && typeof rawCache.variants === 'object' ? rawCache.variants : {},
    trades: rawCache.trades && typeof rawCache.trades === 'object' ? rawCache.trades : {},
  };
  const activeTrades = Array.isArray(p?.activeTrades)
    ? (active ? p.activeTrades.map((t) => mergeTradeWithCachedPnl(t, hydratedCache.trades, true)) : p.activeTrades)
    : [];

  return {
    sessionActive: active,
    sessionPaused: false,
    pausedStrategies: [],
    strategyGateStates: {},
    strategyId: sid,
    balance: p?.balance !== undefined ? p.balance : 10000,
    totalPnl: (active && toNumber(p?.totalPnl, 0) === 0 && toNumber(hydratedCache.totalPnl, 0) !== 0) ? toNumber(hydratedCache.totalPnl, 0) : (p?.totalPnl ?? 0),
    realizedPnl: (active && toNumber(p?.realizedPnl, 0) === 0 && toNumber(hydratedCache.realizedPnl, 0) !== 0) ? toNumber(hydratedCache.realizedPnl, 0) : (p?.realizedPnl ?? 0),
    activePnl: (active && toNumber(p?.activePnl, 0) === 0 && toNumber(hydratedCache.activePnl, 0) !== 0) ? toNumber(hydratedCache.activePnl, 0) : (p?.activePnl ?? 0),
    lastKnownPnl: hydratedCache,
    totalRiskPct: (active && toNumber(p?.totalRiskPct, 0) === 0 && toNumber(hydratedCache.totalRiskPct, 0) > 0) ? toNumber(hydratedCache.totalRiskPct, 0) : (p?.totalRiskPct ?? 0),
    totalSlUsed: (active && toNumber(p?.totalSlUsed, 0) === 0 && toNumber(hydratedCache.totalSlUsed, 0) > 0) ? toNumber(hydratedCache.totalSlUsed, 0) : (p?.totalSlUsed ?? 0),
    totalEstPnlToRealize: (active && toNumber(p?.totalEstPnlToRealize, 0) === 0 && toNumber(hydratedCache.totalEstPnlToRealize, 0) !== 0) ? toNumber(hydratedCache.totalEstPnlToRealize, 0) : (p?.totalEstPnlToRealize ?? 0),
    activeTrades,
    logs: [],
    scannerResults: [],
    variantScannerResults: {},
    variantStats: p?.variantStats && typeof p.variantStats === 'object' ? p.variantStats : {},
    activeWindows: [],
    tradeHistory: [],
    sessionTradeHistory: [],
    sessionTradeHistoryId: null,
    tradeHistoryCounts: null,
    sessionTradeHistoryCounts: null,
    lifetimeAnalytics: null,
    gateState: null,
    gateReason: null,
    nextSlotTs: null,
    hibernating: false,
    hibernationMode: cfg.hibernation_mode || 'adaptive',
    isAdaptiveTightened: false,
    agreementRequired: false,
    tradfiAgreementRequired: false,
    scannerPaused: false,
    lastScanTs: p?.lastScanTs ?? 0,
    nextScanTs: null,
    scanIntervalMs: 15000,
    lastAuthoritativeUpdateTs: p?.lastAuthoritativeUpdateTs ?? 0,
    sessionList: [],
    sessionListCounts: null,
    statusLastSession: null,
    monitoring: null,
    isEcoMode: false,
    analytics: null,
    lastUdsBalanceReason: null,
    lastUdsBalanceTs: null,
    apiStatus: { isBanned: false, isRateLimited: false, isGeoBlocked: false, banUntil: null, lastErrorMessage: null },
    tradesInPeriod: undefined,
    maxTradesPeriod: undefined,
    tradesIn24h: undefined,
    maxTrades24h: undefined,
    effectivePeriodMs: undefined,
    jitterFactor: undefined,
    entryCount: (active && toNumber(p?.entryCount, 0) === 0 && toNumber(hydratedCache.entryCount, 0) > 0) ? toNumber(hydratedCache.entryCount, 0) : (p?.entryCount ?? 0),
    hitCount: (active && toNumber(p?.hitCount, 0) === 0 && toNumber(hydratedCache.hitCount, 0) > 0) ? toNumber(hydratedCache.hitCount, 0) : (p?.hitCount ?? 0),
    stats: undefined,
    alerts: [],
    initialStatusLoaded: false,
    isSyncing: false,
    isSyncingOnResume: active,
    configSyncing: false,
    sessionsLoading: false,
    historyLoading: false,
    analyticsLoading: false,
    rateLimit: { used_weight_1m: 0, limit: ENGINE_CONSTANTS.BINANCE_RATE_LIMIT_DEFAULT, used_pct: 0 },
    rateLimitLastSync: new Date().toISOString(),
    config: cfg,
    lastLocalConfigEditTs: 0,
  };
};

export const useTradingStore = createWithEqualityFn(persist((set, get) => ({
  sessionActive: false, sessionPaused: false, pausedStrategies: [], strategyGateStates: {}, strategyId: null, balance: 10000, totalPnl: 0, realizedPnl: 0, activePnl: 0, lastKnownPnl: createEmptyLastKnownPnl(), totalRiskPct: 0, totalSlUsed: 0, totalEstPnlToRealize: 0,
  activeTrades: [], logs: [], logLimit: 50, logFilters: readPersistedJson('decision_log_filters', DEFAULT_LOG_FILTERS, sanitizeLogFilters), scannerResults: [], variantScannerResults: {}, variantStats: {}, activeWindows: [], tradeHistory: [], sessionTradeHistory: [], sessionTradeHistoryId: null, tradeHistoryCounts: null, sessionTradeHistoryCounts: null, historyLimit: 250, historyNextCursor: null, historyHasMore: false, sessionHistoryNextCursor: null, sessionHistoryHasMore: false, lifetimeAnalytics: null,
  gateState: null, gateReason: null, nextSlotTs: null, hibernating: false, hibernationMode: 'adaptive', isAdaptiveTightened: false, agreementRequired: false, tradfiAgreementRequired: false, scannerPaused: false, lastScanTs: 0, nextScanTs: null, scanIntervalMs: 15000, lastAuthoritativeUpdateTs: 0, wsStatus: 'offline', sessionList: [], sessionListCounts: null, sessionListLimit: 20, statusLastSession: null, monitoring: null, isEcoMode: false, analytics: null, lastUdsBalanceReason: null, lastUdsBalanceTs: null,
  apiStatus: { isBanned: false, isRateLimited: false, isGeoBlocked: false, banUntil: null, lastErrorMessage: null },
  tradesInPeriod: undefined, maxTradesPeriod: undefined, tradesIn24h: undefined, maxTrades24h: undefined,
  effectivePeriodMs: undefined, jitterFactor: undefined,
  entryCount: 0, hitCount: 0,
  alerts: [],
  initialStatusLoaded: false,
  isEngineSwitching: false,
  isSyncing: false, isSyncingOnResume: false, configSyncing: false,
  sessionsLoading: false, historyLoading: false, analyticsLoading: false,
  debugToolsEnabled: localStorage.getItem('debug_tools_enabled') === 'true',
  rateLimit: { used_weight_1m: 0, limit: ENGINE_CONSTANTS.BINANCE_RATE_LIMIT_DEFAULT, used_pct: 0 },
  rateLimitLastSync: new Date().toISOString(),
  config: defaultConfig,
  sidebarCollapsed: localStorage.getItem('sidebar_collapsed') === 'true', 
  healthEnabled: localStorage.getItem('health_enabled') !== 'false',
  streamingEnabled: localStorage.getItem('streaming_enabled') !== 'false',
  uiEcoMode: localStorage.getItem('ui_eco_mode') === 'true',
  viewMode: loadViewMode(),
  _syncClientProfileToBackend: (prevMode = null) => {
    const st = get();
    const profile = getClientStreamProfile(st.viewMode);
    const prevProfile = prevMode ? getClientStreamProfile(prevMode) : null;
    const hydrateScanner = Boolean(prevProfile && !prevProfile.scannerEnabled && profile.scannerEnabled);
    const hydrateMonitoring = Boolean(prevProfile && !prevProfile.monitoringEnabled && profile.monitoringEnabled);
    const ws = st.ws;
    if (ws && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify({
          type: 'set_client_profile',
          ...profile,
          ...(hydrateScanner ? { hydrateScanner: true } : {}),
          ...(hydrateMonitoring ? { hydrateMonitoring: true } : {}),
        }));
      } catch (_) {}
    }
    return { profile, prevProfile };
  },
  setViewMode: (mode) => {
    const prevMode = get().viewMode;
    const next = saveViewMode(mode);
    const nextProfile = getClientStreamProfile(next);
    const prevProfile = getClientStreamProfile(prevMode);
    const subs = get()._subscriptions;
    const hasScannerInterest = Boolean(subs && (subs.strategies?.size > 0 || subs.scannerSymbols?.size > 0));
    const memTrim = {};
    if (!nextProfile.scannerEnabled && !hasScannerInterest) {
      memTrim.scannerResults = [];
      memTrim.variantScannerResults = {};
    }
    if (!nextProfile.logsEnabled) {
      memTrim.logs = [];
    }
    set({ viewMode: next, ...memTrim });
    get()._syncClientProfileToBackend(prevMode);
    if (!prevProfile.logsEnabled && nextProfile.logsEnabled && typeof get().fetchLogs === 'function') {
      get().fetchLogs();
    }
  },
  cycleViewMode: () => {
    const next = getNextViewMode(get().viewMode);
    get().setViewMode(next);
  },
  isThrottled: false,
  theme: (typeof localStorage !== 'undefined' && localStorage.getItem('momentum_theme')) || 'default',
  appearance: loadAppearanceSettings(),
  setTheme: (theme) => {
    try {
      if (typeof localStorage !== 'undefined' && theme) {
        localStorage.setItem('momentum_theme', theme);
      }
    } catch (_) {}
    set({ theme });
    applyTheme(theme, get().appearance);
  },
  setAppearance: (patch) => {
    const current = get().appearance || DEFAULT_APPEARANCE;
    const next = saveAppearanceSettings({ ...current, ...(patch || {}) });
    set({ appearance: next });
    applyTheme(get().theme, next);
  },
  resetAppearance: () => {
    const next = saveAppearanceSettings(DEFAULT_APPEARANCE);
    set({ appearance: next });
    applyTheme(get().theme, next);
  },
  setUiEcoMode: (eco) => {
    localStorage.setItem('ui_eco_mode', String(!!eco));
    if (typeof document !== 'undefined' && document.body) {
      if (eco) document.body.classList.add('ui-eco-mode');
      else document.body.classList.remove('ui-eco-mode');
    }
    set({ uiEcoMode: !!eco });
  },

  addAlert: (alert) => {
     const now = Date.now();
     const id = Math.random().toString(36).substring(2, 11);
     const rawMsg = alert?.message;
     const normalizedMsg = Array.isArray(rawMsg)
       ? rawMsg.map(item => (typeof item === 'string' ? item.trim() : JSON.stringify(item))).filter(Boolean).join('; ')
       : (rawMsg !== undefined && rawMsg !== null && typeof rawMsg !== 'string' ? String(rawMsg) : rawMsg);
     const newAlert = { id, ts: now, level: 'info', ...alert, message: normalizedMsg };

     set(st => {
       const alerts = st.alerts || [];
       const existing = alerts.find(
         a => a.level === newAlert.level && a.title === newAlert.title && a.message === newAlert.message && (now - a.ts < 60000)
       );
       if (existing) {
          const updated = { ...existing, ts: now, count: (existing.count || 1) + 1 };
          return { alerts: [updated, ...alerts.filter(a => a.id !== existing.id)].slice(0, 10) };
       }
       return { alerts: [newAlert, ...alerts].slice(0, 10) };
     });
  },

  removeAlert: (targetId) => {
    set(st => ({
      alerts: (st.alerts || []).filter(a => a.id !== targetId)
    }));
  },
  
  _subscriptions: { trades: new Map(), strategies: new Map(), scannerSymbols: new Map(), globalTrades: 0, scanner: 0 },
  _focusTimer: null,
  _lastFocusChangeTs: 0,
  registerInterest: (type, id) => {
    const subs = { ...get()._subscriptions };
    if (type === 'trade') subs.trades.set(id, (subs.trades.get(id) || 0) + 1);
    else if (type === 'strategy') subs.strategies.set(id, (subs.strategies.get(id) || 0) + 1);
    else if (type === 'scanner_symbol') subs.scannerSymbols.set(id, (subs.scannerSymbols.get(id) || 0) + 1);
    else if (type === 'global_trades') subs.globalTrades++;
    else if (type === 'scanner') subs.scanner++;
    set({ _subscriptions: subs, _lastFocusChangeTs: Date.now() });
    get()._syncFocusToBackend();
  },
  unregisterInterest: (type, id) => {
    const subs = { ...get()._subscriptions };
    if (type === 'trade') { const count = (subs.trades.get(id) || 0) - 1; if (count <= 0) subs.trades.delete(id); else subs.trades.set(id, count); }
    else if (type === 'strategy') { const count = (subs.strategies.get(id) || 0) - 1; if (count <= 0) subs.strategies.delete(id); else subs.strategies.set(id, count); }
    else if (type === 'scanner_symbol') { const count = (subs.scannerSymbols.get(id) || 0) - 1; if (count <= 0) subs.scannerSymbols.delete(id); else subs.scannerSymbols.set(id, count); }
    else if (type === 'global_trades') subs.globalTrades = Math.max(0, subs.globalTrades - 1);
    else if (type === 'scanner') subs.scanner = Math.max(0, subs.scanner - 1);
    set({ _subscriptions: subs, _lastFocusChangeTs: Date.now() });
    get()._syncFocusToBackend();
  },
  _syncFocusToBackend: () => {
    if (get()._focusTimer) clearTimeout(get()._focusTimer);
    set({ _focusTimer: setTimeout(() => {
      if (get().isThrottled) return;
      const subs = get()._subscriptions;
      const ws = get().ws;
      if (ws && ws.readyState === WebSocket.OPEN) {
        const scannerSymbol = subs.scannerSymbols.size > 0 ? Array.from(subs.scannerSymbols.keys())[0] : null;
        if (subs.trades.size > 0) {
          ws.send(JSON.stringify({ type: 'set_focus_mode', enabled: true, tradeId: Array.from(subs.trades.keys())[0], scannerSymbol }));
        } else if (subs.strategies.size > 0) {
          ws.send(JSON.stringify({ type: 'set_focus_mode', enabled: true, strategyLabel: Array.from(subs.strategies.keys())[0], scannerSymbol }));
        } else if (scannerSymbol) {
          ws.send(JSON.stringify({ type: 'set_focus_mode', enabled: true, scannerSymbol }));
        } else {
          ws.send(JSON.stringify({ type: 'set_focus_mode', enabled: false, tradeId: null, strategyLabel: null, scannerSymbol: null }));
        }
      }
    }, 50) });
  },
  
  toggleSidebar: () => { const n = !get().sidebarCollapsed; localStorage.setItem('sidebar_collapsed', n); set({ sidebarCollapsed: n }); },
  setHealthEnabled: (e) => { localStorage.setItem('health_enabled', e); set({ healthEnabled: e }); },
  setStreamingEnabled: (e) => { localStorage.setItem('streaming_enabled', e); set({ streamingEnabled: e }); },
  toggleLogFilter: (level) => set((st) => {
    const safeFilters = sanitizeLogFilters(st.logFilters, DEFAULT_LOG_FILTERS);
    const next = { ...safeFilters, [level]: !safeFilters[level] };
    writePersistedJson('decision_log_filters', next);
    return { logFilters: next };
  }),
  setSyncing: (s) => set({ isSyncing: s }),
  prewarmEngine: async (targetMode) => {
    if (!dualEngineEnabled) return null;
    const mode = targetMode === 'paper' ? 'paper' : targetMode === 'live' ? 'live' : null;
    const current = getSelectedEngine();
    if (!mode || mode === current) return null;

    const existing = engineSnapshots[mode];
    if (existing?._prewarmedTs && (Date.now() - existing._prewarmedTs) < 12000) {
      return existing;
    }
    if (prewarmInFlight[mode]) {
      return prewarmInFlight[mode];
    }

    const reqConfig = {
      baseURL: enginePath(mode),
      headers: { 'X-Trading-Engine': mode },
    };

    prewarmInFlight[mode] = (async () => {
      try {
        const vm = get().viewMode;
        const simplified = isSimplifiedMode(vm);
        const balancedOrMore = getViewReductionPct(vm) >= 50;
        const [statusRes, listRes, histRes, analyticsRes] = await Promise.allSettled([
          sessionAPI.status(reqConfig),
          simplified ? Promise.resolve(null) : sessionAPI.list(20, true, reqConfig),
          balancedOrMore ? Promise.resolve(null) : sessionAPI.history('all', 250, reqConfig),
          balancedOrMore ? Promise.resolve(null) : sessionAPI.analytics(reqConfig),
        ]);

        // If the user switched into targetMode while prewarm was in-flight, let switchEngine's own live sync own state.
        if (getSelectedEngine() === mode) return null;

        const base = engineSnapshots[mode]
          ? { ...engineSnapshots[mode] }
          : buildBaseEngineSnapshot(mode);

        if (statusRes.status === 'fulfilled' && statusRes.value?.data) {
          const d = statusRes.value.data;
          const running = !!d.running;
          const sid = running ? (d.strategyId || d.strategy_id || null) : null;
          const prevPrewarmStrategyId = base.strategyId;
          base.sessionActive = running;
          base.strategyId = sid;
          base.sessionPaused = Boolean(d.paused);
          base.pausedStrategies = Array.isArray(d.paused_strategies) ? d.paused_strategies : [];
          base.strategyGateStates = d.strategy_gate_states || {};
          if (d.balance !== undefined) base.balance = resolveSafeBalance(d.balance, base.balance, false);
          if (running) {
            const prevTrades = Array.isArray(base.activeTrades) ? base.activeTrades : [];
            const prevTradeMap = new Map(prevTrades.map((t) => [t.id || t.symbol, t]));
            const prewarmCache = base.lastKnownPnl?.trades || {};
            const isSamePrewarmSession = Boolean(sid && prevPrewarmStrategyId && sid === prevPrewarmStrategyId);
            const prewarmUnpriced = Array.isArray(d.activeTrades) && d.activeTrades.length > 0 && d.activeTrades.every((t) => {
              const idKey = t?.id ? String(t.id) : null;
              const symKey = t?.symbol ? String(t.symbol) : null;
              const cached = (idKey && prewarmCache[idKey]) || (symKey && prewarmCache[symKey]);
              return isTradeUnpricedZero(t, prevTradeMap.get(t.id || t.symbol) || cached);
            });
            const prewarmRealized = d.realizedPnl ?? d.realized_pnl;
            const prevPrewarmRealized = toNumber(base.realizedPnl, 0) !== 0 ? base.realizedPnl : toNumber(base.lastKnownPnl?.realizedPnl, 0);
            const prewarmUnconfirmedEmpty = Boolean(
              isSamePrewarmSession &&
              Array.isArray(d.activeTrades) &&
              d.activeTrades.length === 0 &&
              prevTrades.length > 0 &&
              !hasEmptyResumeClosureEvidence({
                incomingEntryCount: d.stats?.entryCount,
                prevEntryCount: base.entryCount,
                incomingRealizedPnl: prewarmRealized,
                prevRealizedPnl: prevPrewarmRealized,
                incomingHistory: d.history,
                currentActiveTrades: prevTrades,
                incomingVariantStats: d.variant_stats,
                prevVariantStats: base.variantStats,
                cachedVariants: base.lastKnownPnl?.variants,
              })
            );
            if (Array.isArray(d.activeTrades)) {
              if (prewarmUnconfirmedEmpty) {
                base.activeTrades = prevTrades;
              } else {
                base.activeTrades = d.activeTrades
                  .map((t) => normalizeTrade(t, isSamePrewarmSession ? prevTradeMap.get(t.id || t.symbol) : null, isSamePrewarmSession && prewarmUnpriced))
                  .filter(Boolean)
                  .map((t) => mergeTradeWithCachedPnl(t, isSamePrewarmSession ? prewarmCache : {}, isSamePrewarmSession && prewarmUnpriced));
              }
            }
            const prewarmGuard = isSamePrewarmSession && (prewarmUnpriced || prewarmUnconfirmedEmpty);
            base.realizedPnl = resolveNonZeroMetric(d.realizedPnl ?? d.realized_pnl, isSamePrewarmSession ? base.realizedPnl : 0, prewarmGuard);
            base.activePnl = resolveNonZeroMetric(d.activePnl ?? d.active_pnl, isSamePrewarmSession ? base.activePnl : 0, prewarmGuard);
            base.totalPnl = resolveNonZeroMetric(d.totalPnl ?? d.total_pnl, isSamePrewarmSession ? base.totalPnl : 0, prewarmGuard);
            base.totalRiskPct = resolveNonZeroMetric(d.totalRiskPct, isSamePrewarmSession ? base.totalRiskPct : 0, prewarmGuard);
            base.totalSlUsed = resolveNonZeroMetric(d.totalSlUsed, isSamePrewarmSession ? base.totalSlUsed : 0, prewarmGuard);
            base.totalEstPnlToRealize = resolveNonZeroMetric(d.totalEstPnlToRealize ?? d.total_est_pnl_to_realize, isSamePrewarmSession ? base.totalEstPnlToRealize : 0, prewarmGuard);
            base.entryCount = d.stats?.entryCount !== undefined ? (isSamePrewarmSession ? Math.max(toNumber(d.stats.entryCount, 0), toNumber(base.entryCount, 0)) : toNumber(d.stats.entryCount, 0)) : base.entryCount;
            base.hitCount = d.stats?.hitCount !== undefined ? (isSamePrewarmSession ? Math.max(toNumber(d.stats.hitCount, 0), toNumber(base.hitCount, 0)) : toNumber(d.stats.hitCount, 0)) : base.hitCount;
            if (d.variant_stats) {
              base.variantStats = resolveVariantStats(d.variant_stats, isSamePrewarmSession ? base.variantStats : {}, prewarmGuard, {
                activeTrades: base.activeTrades,
                baseLabel: base.config?.strategy_label,
                cachedTrades: isSamePrewarmSession ? prewarmCache : null,
              });
            }
            if (Array.isArray(d.scannerResults)) {
              base.scannerResults = d.scannerResults.map((o) => normalizeOpportunity(o, null)).filter(Boolean);
            }
            if (Array.isArray(d.activeWindows)) base.activeWindows = d.activeWindows;
            base.statusLastSession = null;
          } else {
            base.activeTrades = [];
            base.activePnl = 0;
            base.totalRiskPct = 0;
            base.totalSlUsed = 0;
            base.totalEstPnlToRealize = 0;
            base.variantStats = {};
            base.statusLastSession = d.lastSession || base.statusLastSession || null;
          }
          base.gateState = d.gateState ?? base.gateState;
          base.gateReason = d.gateReason ?? d.reason ?? base.gateReason;
          base.nextSlotTs = d.nextSlotTs ?? base.nextSlotTs;
          base.hibernating = d.hibernating ?? base.hibernating;
          base.hibernationMode = d.hibernation_mode ?? d.hibernationMode ?? base.hibernationMode;
          base.isAdaptiveTightened = d.isAdaptiveTightened ?? base.isAdaptiveTightened;
          base.scannerPaused = d.scannerPaused ?? base.scannerPaused;
          if (d.apiStatus) base.apiStatus = d.apiStatus;
          if (d.config && typeof d.config === 'object' && !Array.isArray(d.config)) {
            base.config = mergeConfigObjects(base.config || defaultConfig, {
              ...d.config,
              trading_mode: mode,
              paper_mode: mode === 'paper',
            });
          }
          base.lastKnownPnl = reconcileLastKnownPnl({
            prevCache: base.lastKnownPnl,
            sessionId: sid,
            sessionActive: running,
            stopped: !running,
            activeTrades: base.activeTrades,
            variantStats: base.variantStats,
            totalPnl: base.totalPnl,
            realizedPnl: base.realizedPnl,
            activePnl: base.activePnl,
            entryCount: base.entryCount,
            hitCount: base.hitCount,
            totalRiskPct: base.totalRiskPct,
            totalSlUsed: base.totalSlUsed,
            totalEstPnlToRealize: base.totalEstPnlToRealize,
            holdZero: prewarmGuard,
            isAuthoritativeTradeList: !prewarmUnconfirmedEmpty,
          });
          base.initialStatusLoaded = true;
          base.isSyncingOnResume = prewarmUnconfirmedEmpty || prewarmUnpriced;
          base.lastAuthoritativeUpdateTs = prewarmUnconfirmedEmpty ? (base.lastAuthoritativeUpdateTs || 0) : Date.now();
        }

        if (listRes.status === 'fulfilled' && listRes.value?.data) {
          const payload = listRes.value.data;
          const rawList = Array.isArray(payload) ? payload : (Array.isArray(payload?.sessions) ? payload.sessions : []);
          base.sessionList = rawList
            .map((s) => ({ ...s, startTimeMs: s.startTime ? new Date(s.startTime).getTime() : 0 }))
            .sort((a, b) => {
              const aActive = a.status === 'active' || a.running === true || !a.endTime;
              const bActive = b.status === 'active' || b.running === true || !b.endTime;
              if (aActive !== bActive) return aActive ? -1 : 1;
              return (b.startTimeMs || 0) - (a.startTimeMs || 0);
            });
          if (!Array.isArray(payload) && payload?.sessionCounts && typeof payload.sessionCounts === 'object') {
            base.sessionListCounts = { ...payload.sessionCounts };
          }
        }

        if (histRes.status === 'fulfilled' && histRes.value?.data) {
          const rawTrades = histRes.value.data?.trades || [];
          base.tradeHistory = rawTrades
            .map((t) => normalizeTrade(t, null, false))
            .filter((t) => t && t.status !== 'ENTRY_FAILED')
            .sort((a, b) => (b.exit_ts_ms || 0) - (a.exit_ts_ms || 0));
          if (histRes.value.data?.closedCounts && typeof histRes.value.data.closedCounts === 'object') {
            base.tradeHistoryCounts = { ...histRes.value.data.closedCounts };
          }
          if (base.strategyId) {
            base.sessionTradeHistory = base.tradeHistory.filter((t) => (t.sessionId || t.session_id) === base.strategyId);
            base.sessionTradeHistoryId = base.strategyId;
          }
        }

        if (analyticsRes.status === 'fulfilled' && analyticsRes.value?.data) {
          base.analytics = analyticsRes.value.data;
        }

        base._prewarmedTs = Date.now();
        base._snapshotTs = Date.now();
        engineSnapshots[mode] = base;
        return base;
      } catch (_) {
        return null;
      } finally {
        delete prewarmInFlight[mode];
      }
    })();

    return prewarmInFlight[mode];
  },

  switchEngine: (nextMode, options = {}) => {
    if (!dualEngineEnabled) return false;
    const prevMode = getSelectedEngine();
    const targetMode = nextMode === 'paper' ? 'paper' : 'live';
    if (!prevMode || targetMode === prevMode) return false;

    const { pushHistory = true } = options || {};

    // 1. Capture outgoing engine snapshot cleanly before mutating globals or storage name
    engineSnapshots[prevMode] = extractEngineSnapshot(get());

    // 2. Neutralize and close current engine WebSocket + clear engine-scoped timers
    clearEngineTimers();
    const prevWs = get().ws;
    if (prevWs) {
      prevWs.onopen = null;
      prevWs.onmessage = null;
      prevWs.onerror = null;
      prevWs.onclose = null;
      try { prevWs.close(1000, 'Engine Switch'); } catch (_) {}
    }

    // 3. Advance monotonic generation so any in-flight HTTP/WS work for prevMode is discarded
    engineGeneration += 1;

    // 4. Reset engine-specific detail hashes back to overview before switching URL
    let resetRouteToRoot = false;
    if (typeof window !== 'undefined') {
      const h = window.location.hash || '';
      if (h.startsWith('#/strategy/') || h.startsWith('#/trade/')) {
        resetRouteToRoot = true;
      }
    }

    // 5. Switch persistence target key FIRST so restoring nextMode never writes to prevMode's key
    if (typeof useTradingStore?.persist?.setOptions === 'function') {
      useTradingStore.persist.setOptions({ name: engineStorageKey('momentum_trading_store', targetMode) });
    }

    // 6. Switch reactive API client baseURL BEFORE restoring target snapshot
    setApiEngineMode(targetMode);

    // 7. Synchronously restore targetMode snapshot BEFORE notifying useSelectedEngine listeners
    // so no intermediate render can ever show outgoing engine numbers under the new engine's badge.
    // When targetMode lacks a fresh (<5s) warm cache, set isEngineSwitching=true so KPI views render
    // zero-CLS shimmer placeholders instead of flashing stale localStorage/old-snapshot values before
    // the authoritative status arrives.
    const cachedSnap = engineSnapshots[targetMode];
    const hasWarmCache = Boolean(cachedSnap && cachedSnap.initialStatusLoaded);
    const cacheAge = cachedSnap ? (Date.now() - (cachedSnap._prewarmedTs || cachedSnap._snapshotTs || 0)) : Infinity;
    const hasFreshCache = hasWarmCache && cacheAge < 2500;
    const nextSnap = cachedSnap ? { ...cachedSnap } : buildBaseEngineSnapshot(targetMode);
    const prewarmAge = cachedSnap?._prewarmedTs ? (Date.now() - cachedSnap._prewarmedTs) : Infinity;
    const needsFreshDetailFetch = !hasWarmCache || prewarmAge > 2000;
    const hasHistoryInSnap = Array.isArray(nextSnap.tradeHistory) && nextSnap.tradeHistory.length > 0;
    const hasSessionsInSnap = Array.isArray(nextSnap.sessionList) && nextSnap.sessionList.length > 0;

    const currentViewMode = get().viewMode;
    const isSimplifiedSwitch = isSimplifiedMode(currentViewMode);
    const isBalancedOrMoreSwitch = getViewReductionPct(currentViewMode) >= 50;
    const isOnHistoryRoute = typeof window !== 'undefined' && String(window.location.hash || '').startsWith('#/history');
    const shouldFetchHistoryOnSwitch = needsFreshDetailFetch && (!isBalancedOrMoreSwitch || isOnHistoryRoute);

    set({
      ...nextSnap,
      ws: null,
      wsStatus: 'offline',
      wsError: null,
      apiError: null,
      isEngineSwitching: !hasFreshCache,
      isSyncing: !hasFreshCache,
      isSyncingOnResume: Boolean(nextSnap.sessionActive && needsFreshDetailFetch),
      ...(nextSnap.sessionActive && hasFreshCache && needsFreshDetailFetch ? { _lastFocusChangeTs: Date.now() } : { _lastFocusChangeTs: 0 }),
      configSyncing: false,
      sessionsLoading: needsFreshDetailFetch && !hasSessionsInSnap && !isSimplifiedSwitch,
      historyLoading: needsFreshDetailFetch && !hasHistoryInSnap && (!isBalancedOrMoreSwitch || isOnHistoryRoute),
      analyticsLoading: needsFreshDetailFetch && !nextSnap.analytics && !isBalancedOrMoreSwitch,
    });

    // Notify URL & useSelectedEngine subscribers atomically after store swap
    setSelectedEngine(targetMode, { pushHistory, resetRouteToRoot });
    if (resetRouteToRoot && typeof window !== 'undefined') {
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    }

    // 8. Reconcile freshly in background without blocking the first paint frame.
    // Only connect WS eagerly when we have a fresh (<2.5s) verified snapshot indicating an active session;
    // on stale or cold switches, let sync() commit authoritatively once before opening WS to avoid dual-commit rushes.
    if (hasFreshCache && nextSnap.sessionActive) {
      get().connectWS();
    }
    if (needsFreshDetailFetch) {
      get().sync(0, { forceDetails: true });
      if (!isSimplifiedSwitch) get().fetchSessions();
      if (!isBalancedOrMoreSwitch) get().fetchAnalytics();
      if (shouldFetchHistoryOnSwitch) {
        if (isSimplifiedSwitch) {
          const leanLimit = getSimplifiedHistoryInitialLimit(currentViewMode) || 60;
          get().fetchTradeHistory('all', leanLimit, { includeCounts: false });
        } else {
          get().fetchTradeHistory('all');
        }
      }
    } else {
      // Even on ultra-fresh hover prewarm, verify lightweight status cleanly in background
      get().sync(0, { forceDetails: false });
    }

    return true;
  },

  // Initial hydration and resume fallback must both use the same ordered
  // REST/WS freshness guard before committing a status snapshot.
  acceptRestStatus: (reqStartedAt, serverTs) => {
    if (!resumeBarrier.shouldAcceptRestStatus({
      reqStartedAt,
      serverTs,
      lastAuthoritativeUpdateTs: get().lastAuthoritativeUpdateTs,
    })) return false;
    if (activeFrameCoalescer) activeFrameCoalescer.clearPending();
    return true;
  },
  sync: async (retryCount = 0, options = {}) => {
    // SRE: Guard against concurrent in-flight sync calls
    if (activeSyncPromise) {
      return activeSyncPromise;
    }

    if (syncRetryTimeout) {
      clearTimeout(syncRetryTimeout);
      syncRetryTimeout = null;
    }

    const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
    const isHiddenBg = typeof document !== 'undefined' && document.hidden;
    if (isOffline || (retryCount > 0 && (isHiddenBg || get().isThrottled))) {
      set({ isSyncing: false, isSyncingOnResume: false, isEngineSwitching: false });
      return;
    }

    const reqGen = engineGeneration;
    const reqEngine = getSelectedEngine();

    const currentSyncPromise = (async () => {
      try {
        const prevSt = get();
        const prevSessionActive = prevSt.sessionActive;
        const prevStrategyId = prevSt.strategyId;
        const prevActiveTradeCount = (prevSt.activeTrades || []).length;

        const reqStartedAt = Date.now();
        const res = await sessionAPI.status({ timeout: 25000 });
        if (reqGen !== engineGeneration || getSelectedEngine() !== reqEngine) return;

        const running = !!res.data.running;
        const incomingSid = res.data.strategyId || res.data.strategy_id || null;

        // Monotonic REST freshness guard: never let a slower REST status overwrite newer live WS frames
        if (!get().acceptRestStatus(reqStartedAt, res.data?._serverTs)) {
          // A discarded response must never end a newer in-progress resume.
          set({ isSyncing: false });
          // The wakeup safety timer may have joined this old in-flight promise;
          // schedule a fresh request if no authoritative snapshot has arrived.
          if (get().isSyncingOnResume && !get().isThrottled && retryCount < 5) {
            syncRetryTimeout = setTimeout(() => {
              syncRetryTimeout = null;
              if (reqGen !== engineGeneration || getSelectedEngine() !== reqEngine || get().isThrottled || !get().isSyncingOnResume) return;
              get().sync(retryCount + 1, options);
            }, 500);
          }
          return;
        }

        // BOLT: Atomic session + stats merge via updateStats (eliminates intermediate 0-flash before metrics arrive)
        get().updateStats({
          _authoritative: true,
          running,
          sessionActive: running,
          status: res.data.status,
          strategyId: incomingSid,
          lastSession: res.data.lastSession,
          balance: res.data.balance,
          realizedPnl: res.data.realizedPnl ?? res.data.realized_pnl,
          activePnl: res.data.activePnl ?? res.data.active_pnl,
          totalPnl: res.data.totalPnl ?? res.data.total_pnl,
          entryCount: res.data.stats?.entryCount,
          hitCount: res.data.stats?.hitCount,
          totalRiskPct: res.data.totalRiskPct,
          totalSlUsed: res.data.totalSlUsed,
          totalEstPnlToRealize: res.data.totalEstPnlToRealize ?? res.data.total_est_pnl_to_realize,
          activeTrades: res.data.activeTrades,
          variantStats: res.data.variant_stats,
          isAdaptiveTightened: res.data.isAdaptiveTightened,
          nextSlotTs: res.data.nextSlotTs,
          gateState: res.data.gateState,
          gateReason: res.data.gateReason ?? res.data.reason,
          hibernating: res.data.hibernating,
          hibernationMode: res.data.hibernation_mode ?? res.data.hibernationMode,
          scannerPaused: res.data.scannerPaused,
          apiStatus: res.data.apiStatus,
          lastUdsBalanceReason: res.data.lastUdsBalanceReason ?? undefined,
          lastUdsBalanceTs: res.data.lastUdsBalanceTs ?? undefined,
          scannerResults: res.data.scannerResults,
          activeWindows: res.data.activeWindows,
          tradeHistory: res.data.history,
          config: res.data.config,
          pausedStrategies: res.data.paused_strategies,
          strategyGateStates: res.data.strategy_gate_states,
          rateLimitLastSync: res.data.rateLimit ? new Date().toISOString() : undefined,
        });

        if (running) {
          get().connectWS();
        } else if (prevSessionActive && (res.data.status === 'stopped' || res.data.running === false)) {
          // When backend REST status confirms session is no longer running, exit resuming state
          get().setSessionActive(false, null);
        }

        // SRE P2: Re-read state fresh with get() so stale snapshot doesn't leave error banner visible
        if (get().apiError) {
          get().clearApiError();
        }

        // Specific event trigger: Only refresh full history & analytics if session state changed or trade closed
        const sessionChanged = (running !== prevSessionActive) || (res.data.strategyId && res.data.strategyId !== prevStrategyId);
        const incomingTradeCount = Array.isArray(res.data.activeTrades) ? res.data.activeTrades.length : 0;
        const tradeClosed = prevActiveTradeCount > incomingTradeCount;

        if (options?.forceDetails || sessionChanged || tradeClosed) {
          triggerDetailRefresh(get, sessionChanged, true);
        }
      } catch (e) {
        if (reqGen !== engineGeneration || getSelectedEngine() !== reqEngine) return;
        // SRE P3: Reset syncing feedback states if request was aborted
        if (e?.code === 'ERR_CANCELED' || e?.name === 'CanceledError') {
          set({ isSyncing: false, isSyncingOnResume: false, isEngineSwitching: false });
          return;
        }

        // SRE: Do not endlessly retry on 4xx client errors (401, 403, 404, 451)
        const httpStatus = e?.response?.status;
        if (httpStatus >= 400 && httpStatus < 500) {
          set({ isSyncing: false, isSyncingOnResume: false, isEngineSwitching: false });
          return;
        }

        const isTransientNetworkOrTimeout =
          e?.code === 'ECONNABORTED' ||
          e?.code === 'ETIMEDOUT' ||
          e?.code === 'ERR_NETWORK' ||
          /timeout/i.test(String(e?.message || ''));

        const nowOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
        const nowBackgrounded = (typeof document !== 'undefined' && document.hidden) || get().isThrottled;

        if (nowOffline || nowBackgrounded) {
          console.warn('[Store] Sync paused while offline/backgrounded:', e?.message || e);
          set({ isSyncing: false, isSyncingOnResume: false, isEngineSwitching: false });
          return;
        }

        if (retryCount < 5) {
          // SRE P1: Jittered exponential backoff
          const baseDelay = Math.min(1500 * Math.pow(1.5, retryCount), 8000);
          const jitteredDelay = Math.floor(baseDelay * (0.8 + Math.random() * 0.4));
          syncRetryTimeout = setTimeout(() => {
            syncRetryTimeout = null;
            if (reqGen !== engineGeneration || getSelectedEngine() !== reqEngine) return;
            get().sync(retryCount + 1, options);
          }, jitteredDelay);
        } else {
          if (isTransientNetworkOrTimeout) {
            console.warn('[Store] Sync timed out after retries; waiting for next connection/resume event:', e?.message || e);
          } else {
            console.error("Manual sync failed", e);
          }
          set({ isSyncing: false, isSyncingOnResume: false, isEngineSwitching: false });
        }
      } finally {
        if (activeSyncPromise === currentSyncPromise) {
          activeSyncPromise = null;
        }
      }
    })();

    activeSyncPromise = currentSyncPromise;
    return activeSyncPromise;
  },
  setThrottled: (t, options = {}) => {
    const wasThrottled = get().isThrottled;
    const isOnlineWakeup = !t && options?.reason === 'online';
    const isResumingWakeup = !t && (wasThrottled || options?.forceResync === true);
    // React's visibility effect can run after the native resume/pageshow handler.
    // An unchanged visibility value must not cancel sync feedback or its fallback timer.
    if (t === wasThrottled && !options?.forceResync && !isOnlineWakeup) return;
    // Android emits several wakeup events for one foreground transition. Deduplicate
    // them even if the first snapshot already arrived. Real background/online transitions
    // still initiate a fresh sync.
    const now = Date.now();
    if (isResumingWakeup && !wasThrottled && !isOnlineWakeup &&
        lastResumeWakeupTs !== null && now - lastResumeWakeupTs < 650) return;
    if (t) lastResumeWakeupTs = null;
    else if (isResumingWakeup) lastResumeWakeupTs = now;
    const isSyncingOnResume = isResumingWakeup && (get().sessionActive || isOnlineWakeup);
    console.log(`[Store] setThrottled: ${wasThrottled} -> ${t} (forceResync=${!!options?.forceResync}, reason=${options?.reason || 'visibility'}). isSyncingOnResume will be: ${isSyncingOnResume}`);
    set({
      isThrottled: t,
      isSyncingOnResume,
      ...(isResumingWakeup ? { _lastFocusChangeTs: Date.now() } : {}),
      // On clean online recovery, clear stale transient errors so UI resumes without a red flash
      ...(isOnlineWakeup ? { wsError: null, apiError: null, reconnectAttempts: 0 } : {}),
    });

    if (resumeSyncSafetyTimeout) {
      clearTimeout(resumeSyncSafetyTimeout);
      resumeSyncSafetyTimeout = null;
    }

    if (t) {
      // Going to background/frozen state: drop any pending coalesced rAF frames so they never flush late
      if (activeFrameCoalescer) activeFrameCoalescer.clearPending();
      resumeBarrier.clearBarrier();
    }

    // Arm the barrier even when the old socket is already gone, so a REST
    // request begun before the wake cannot overwrite the cached display.
    let resumeSeq;
    if (isResumingWakeup) {
      if (activeFrameCoalescer) activeFrameCoalescer.clearPending();
      resumeSeq = resumeBarrier.beginResume(Date.now());
    }
    const ws = get().ws;
    if (ws && ws.readyState === WebSocket.OPEN) {
      if (isResumingWakeup) {
        try {
          ws.send(JSON.stringify({ type: 'set_active', active: true, resync: true, resumeSeq }));
        } catch {
          // Half-open zombie socket after offline toggle: close and reconnect cleanly
          try { ws.close(); } catch (_) {}
          set({ ws: null });
          if (get().sessionActive) get().connectWS();
        }
      } else {
        try {
          ws.send(JSON.stringify({ type: 'set_active', active: !t }));
        } catch (_) {}
      }
    } else if (!t && get().sessionActive) {
      // If returning to the app and WS was disconnected during sleep/offline, reconnect immediately
      get().connectWS();
    }

    if (isOnlineWakeup && !get().sessionActive) {
      // Cold-start offline or remote session start while offline: always refresh authoritative status on reconnect
      get().sync();
      return;
    }

    if (!t && get().sessionActive) {
      // SRE Fallback: Invoke REST sync if WS doesn't deliver an authoritative update promptly (faster on online recovery to detect zombie sockets)
      const safetyDelayMs = isOnlineWakeup ? 1400 : 2500;
      resumeSyncSafetyTimeout = setTimeout(() => {
        resumeSyncSafetyTimeout = null;
        const state = get();
        if (state.isThrottled) return;
        const timeSinceUpdate = Date.now() - (state.lastAuthoritativeUpdateTs || 0);
        if (timeSinceUpdate > 3000 || state.wsStatus !== 'live' || state.isSyncingOnResume) {
          console.log('[Store] WS update delayed on resume, invoking safety REST sync');
          if (isOnlineWakeup && state.ws && state.ws.readyState === WebSocket.OPEN && state.isSyncingOnResume) {
            // Recycle half-open mobile zombie socket that never echoed resumeSeq
            try { state.ws.close(); } catch (_) {}
            set({ ws: null });
          }
          get().sync();
        }
      }, safetyDelayMs);
    }
  },
  setFocusMode: (f, tid = null, s = null, scannerSymbol = null) => { set({ _lastFocusChangeTs: Date.now() }); const ws = get().ws; if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'set_focus_mode', enabled: f, tradeId: tid, strategyLabel: s, scannerSymbol })); },
  setSessionActive: (a, id) => {
    const prevState = get();
    const wasActive = prevState.sessionActive;
    const isNewSessionId = Boolean(a && id && prevState.strategyId && id !== prevState.strategyId);
    set({
      sessionActive: a,
      strategyId: id,
      ...(a ? { isSyncingOnResume: true, _lastFocusChangeTs: Date.now() } : {}),
      ...(isNewSessionId
        ? {
            totalPnl: 0,
            realizedPnl: 0,
            activePnl: 0,
            entryCount: 0,
            hitCount: 0,
            totalRiskPct: 0,
            totalSlUsed: 0,
            totalEstPnlToRealize: 0,
            lastKnownPnl: createEmptyLastKnownPnl(id),
          }
        : {}),
    });

    if (a) {
      get().connectWS();
    } else {
      get().disconnectWS();
      // Clear active config drafts and loaded preset names from storage when deactivating/closing a session
      if (typeof sessionStorage !== 'undefined') {
        sessionStorage.removeItem(engineStorageKey('config_draft'));
        sessionStorage.removeItem(engineStorageKey('loaded_preset_name'));
      }
      // Proactively clear ephemeral state on termination while preserving user strategy configuration
      set(st => ({
        activeTrades: [],
        activePnl: 0,
        lastKnownPnl: reconcileLastKnownPnl({
          prevCache: st.lastKnownPnl,
          sessionId: st.strategyId,
          sessionActive: false,
          stopped: true,
          activeTrades: [],
          variantStats: st.variantStats,
          totalPnl: st.totalPnl,
          realizedPnl: st.realizedPnl,
          activePnl: 0,
          holdZero: false,
          isAuthoritativeTradeList: true,
        }),
        scannerResults: [],
        variantScannerResults: {},
        variantStats: {},
        sessionTradeHistory: [],
        sessionTradeHistoryId: null,
        sessionTradeHistoryCounts: null,
        gateState: null,
        gateReason: null,
        hibernating: false,
        totalRiskPct: 0,
        totalSlUsed: 0,
        isSyncingOnResume: false,
        sessionPaused: false,
        pausedStrategies: [],
        strategyGateStates: {},
        nextScanTs: null
      }));
      // Fetch fresh history and analytics after termination
      if (wasActive) {
        get().sync();
        triggerDetailRefresh(get, true, true);
      }
    }
  },
  fetchSessions: async (limit) => {
    const reqGen = engineGeneration;
    const reqEngine = getSelectedEngine();
    const stSnapshot = get();
    const hasExplicitLimit = limit !== undefined && limit !== null && limit !== '';
    const resolvedLimit = hasExplicitLimit
      ? (limit === 'ALL' || limit === 'all' ? 500 : Math.min(Math.max(Number(limit) || 20, 1), 500))
      : (stSnapshot.sessionListLimit || 20);
    const dedupKey = `sessions:${reqEngine}:${reqGen}:${resolvedLimit}`;
    if (inFlightAuxRequests.has(dedupKey)) {
      return inFlightAuxRequests.get(dedupKey);
    }
    set({ sessionsLoading: true });
    const promise = (async () => {
      try {
        const r = await sessionAPI.list(resolvedLimit, true);
        if (reqGen !== engineGeneration || getSelectedEngine() !== reqEngine) return;
      const payload = r?.data;
      const rawList = Array.isArray(payload) ? payload : (Array.isArray(payload?.sessions) ? payload.sessions : []);
      const incomingSessions = rawList.map(s => ({ ...s, startTimeMs: s.startTime ? new Date(s.startTime).getTime() : 0 }));
      const nextCounts = !Array.isArray(payload) && payload?.sessionCounts && typeof payload.sessionCounts === 'object'
        ? { ...payload.sessionCounts }
        : (!Array.isArray(payload) && Number.isFinite(Number(payload?.totalCount))
            ? { total: Number(payload.totalCount) }
            : null);
      set(st => {
        const existingList = Array.isArray(st.sessionList) ? st.sessionList : [];
        const incomingIds = new Set(incomingSessions.map(s => s?.id).filter(Boolean));
        const isTruncatedByLimit = incomingSessions.length >= resolvedLimit && existingList.length > incomingSessions.length;
        const retainedOlder = isTruncatedByLimit
          ? existingList.filter(s => s?.id && !incomingIds.has(s.id))
          : [];
        const effectiveCap = Math.min(500, Math.max(resolvedLimit, isTruncatedByLimit ? existingList.length : 0, incomingSessions.length));
        const mergedSessions = [...incomingSessions, ...retainedOlder]
          .sort((a, b) => {
            const aActive = a.status === 'active' || a.running === true || !a.endTime;
            const bActive = b.status === 'active' || b.running === true || !b.endTime;
            if (aActive !== bActive) return aActive ? -1 : 1;
            return (b.startTimeMs || 0) - (a.startTimeMs || 0);
          })
          .slice(0, effectiveCap);
        return {
          sessionList: mergedSessions,
          ...(nextCounts ? { sessionListCounts: nextCounts } : {}),
          ...(hasExplicitLimit ? { sessionListLimit: resolvedLimit } : {}),
        };
      });
      } catch (e) {} finally {
        if (inFlightAuxRequests.get(dedupKey) === promise) {
          inFlightAuxRequests.delete(dedupKey);
        }
        if (reqGen === engineGeneration && getSelectedEngine() === reqEngine) {
          set({ sessionsLoading: false });
        }
      }
    })();
    inFlightAuxRequests.set(dedupKey, promise);
    return promise;
  },
  fetchLifetimeAnalytics: async (m = 'paper') => {
    const reqGen = engineGeneration;
    const reqEngine = getSelectedEngine();
    set({ analyticsLoading: true });
    try {
      const r = await sessionAPI.getLifetimeAnalytics(m);
      if (reqGen !== engineGeneration || getSelectedEngine() !== reqEngine) return;
      set({ lifetimeAnalytics: r.data });
    } catch (e) {} finally {
      if (reqGen === engineGeneration && getSelectedEngine() === reqEngine) {
        set({ analyticsLoading: false });
      }
    }
  },
  fetchAnalytics: async () => {
    const reqGen = engineGeneration;
    const reqEngine = getSelectedEngine();
    const dedupKey = `analytics:${reqEngine}:${reqGen}`;
    if (inFlightAuxRequests.has(dedupKey)) {
      return inFlightAuxRequests.get(dedupKey);
    }
    const promise = (async () => {
      try {
        const r = await sessionAPI.analytics();
        if (reqGen !== engineGeneration || getSelectedEngine() !== reqEngine) return;
        if (r && r.data) {
          set({ analytics: r.data });
        }
      } catch (e) {
        if (reqGen === engineGeneration) {
          console.warn('[Store] fetchAnalytics error:', e);
        }
      } finally {
        if (inFlightAuxRequests.get(dedupKey) === promise) {
          inFlightAuxRequests.delete(dedupKey);
        }
      }
    })();
    inFlightAuxRequests.set(dedupKey, promise);
    return promise;
  },
  fetchTradeHistory: async (sid = 'all', limit, options = {}) => {
    const reqGen = engineGeneration;
    const reqEngine = getSelectedEngine();
    const isAll = !sid || sid === 'all';
    const hasExplicitLimit = limit !== undefined && limit !== null && limit !== '';
    const stSnapshot = get();
    const knownTotal = isAll
      ? stSnapshot.tradeHistoryCounts?.total
      : (stSnapshot.sessionTradeHistoryId === sid ? stSnapshot.sessionTradeHistoryCounts?.total : null);
    const MAX_PAGE_SIZE = 1000;
    const MAX_CURSOR_PAGES = 10;
    const targetLimit = hasExplicitLimit
      ? (limit === 'ALL' || limit === 'all' ? MAX_PAGE_SIZE * MAX_CURSOR_PAGES : Math.min(Math.max(Number(limit) || 250, 1), MAX_PAGE_SIZE * MAX_CURSOR_PAGES))
      : (knownTotal ? Math.min(Math.max(Number(knownTotal), 1), MAX_PAGE_SIZE * MAX_CURSOR_PAGES) : (stSnapshot.historyLimit || 250));
    const initialCursor = typeof options?.cursor === 'string' && options.cursor ? options.cursor : null;
    const includeSnapshot = Boolean(options?.includeSnapshot);
    const includeCounts = options?.includeCounts !== false;
    const dedupKey = `history:${reqEngine}:${reqGen}:${isAll ? 'all' : sid}:${targetLimit}:${initialCursor || 'head'}:${includeSnapshot ? 'snap' : 'lite'}:${includeCounts ? 'counts' : 'nocount'}`;
    if (inFlightAuxRequests.has(dedupKey)) {
      return inFlightAuxRequests.get(dedupKey);
    }
    set({ historyLoading: true });
    const promise = (async () => {
      try {
        const rawTrades = [];
        let cursor = initialCursor;
        let hasMore = false;
        let nextCursor = null;
        let serverCounts = null;
        let remaining = targetLimit;
        let pagesFetched = 0;

        while (remaining > 0 && pagesFetched < MAX_CURSOR_PAGES) {
          const pageLimit = Math.min(remaining, MAX_PAGE_SIZE);
          const reqParams = {};
          if (cursor) reqParams.cursor = cursor;
          if (includeSnapshot) reqParams.includeSnapshot = 'true';
          if (!includeCounts) reqParams.includeCounts = 'false';
          const r = Object.keys(reqParams).length > 0
            ? await sessionAPI.history(sid, pageLimit, { params: reqParams })
            : await sessionAPI.history(sid, pageLimit);
          if (reqGen !== engineGeneration || getSelectedEngine() !== reqEngine) return;

          const pageTrades = Array.isArray(r.data?.trades) ? r.data.trades : [];
          for (let i = 0; i < pageTrades.length; i++) rawTrades.push(pageTrades[i]);

          if (pagesFetched === 0 && includeCounts) {
            const rawCounts = r.data?.closedCounts;
            serverCounts = rawCounts && typeof rawCounts === 'object'
              ? { ...rawCounts }
              : (Number.isFinite(Number(r.data?.totalCount)) ? { total: Number(r.data.totalCount) } : null);
          }

          hasMore = Boolean(r.data?.hasMore && r.data?.nextCursor);
          nextCursor = hasMore ? r.data.nextCursor : null;
          remaining -= pageTrades.length;
          pagesFetched++;

          if (!hasMore || !nextCursor || pageTrades.length === 0 || initialCursor) {
            break;
          }
          cursor = nextCursor;
        }

        const incoming = rawTrades
          .map(t => normalizeTrade(t, null, false))
          .filter(t => t && t.status !== 'ENTRY_FAILED');
        set(st => {
          const existing = isAll
            ? (st.tradeHistory || [])
            : (st.sessionTradeHistoryId === sid ? (st.sessionTradeHistory || []) : []);
          const getKey = (t) => t.id || `${t.symbol}-${t.exit_ts}`;
          const incomingIds = new Set(incoming.map(getKey));
          const now = Date.now();
          const isCursorAppend = Boolean(initialCursor);
          const isTruncatedByLimit = isCursorAppend || (incoming.length >= targetLimit && existing.length > incoming.length);
          const unpropagated = [];
          const retainedOlder = [];
          for (let i = 0; i < existing.length; i++) {
            const t = existing[i];
            if (!t || t.status === 'ENTRY_FAILED') continue;
            const key = getKey(t);
            if (incomingIds.has(key)) continue;
            const ts = t.exit_ts_ms || (t.exit_ts ? new Date(t.exit_ts).getTime() : 0);
            if (now - ts < 30000) {
              unpropagated.push(t);
            } else if (isTruncatedByLimit) {
              retainedOlder.push(t);
            }
          }
          const effectiveCap = Math.min(
            50000,
            Math.max(targetLimit, isTruncatedByLimit ? existing.length + incoming.length : 0, incoming.length + unpropagated.length)
          );
          const merged = [...unpropagated, ...incoming, ...retainedOlder]
            .sort((a, b) => (b.exit_ts_ms || 0) - (a.exit_ts_ms || 0))
            .slice(0, effectiveCap);

          if (isAll) {
            const activeSid = st.strategyId;
            const shouldSyncActiveSessionHistory = Boolean(
              activeSid && (!st.sessionTradeHistoryId || st.sessionTradeHistoryId === activeSid)
            );
            let nextSessionTradeHistory = st.sessionTradeHistory;
            if (shouldSyncActiveSessionHistory) {
              const fromAll = merged.filter(t => (t.sessionId || t.session_id) === activeSid);
              const existingSessionTrades = st.sessionTradeHistoryId === activeSid
                ? (st.sessionTradeHistory || [])
                : [];
              const seenSessionKeys = new Set(fromAll.map(getKey));
              const extraSessionTrades = existingSessionTrades.filter(t => t && !seenSessionKeys.has(getKey(t)));
              nextSessionTradeHistory = [...fromAll, ...extraSessionTrades]
                .sort((a, b) => (b.exit_ts_ms || 0) - (a.exit_ts_ms || 0))
                .slice(0, 50000);
            }
            return {
              tradeHistory: merged,
              historyNextCursor: nextCursor,
              historyHasMore: hasMore,
              ...(shouldSyncActiveSessionHistory
                ? { sessionTradeHistory: nextSessionTradeHistory, sessionTradeHistoryId: activeSid }
                : {}),
              ...(serverCounts ? { tradeHistoryCounts: serverCounts } : {}),
              ...(hasExplicitLimit && includeCounts ? { historyLimit: targetLimit } : {}),
            };
          }
          return {
            sessionTradeHistory: merged,
            sessionTradeHistoryId: sid,
            sessionHistoryNextCursor: nextCursor,
            sessionHistoryHasMore: hasMore,
            ...(serverCounts ? { sessionTradeHistoryCounts: serverCounts } : {}),
            ...(hasExplicitLimit && includeCounts ? { historyLimit: targetLimit } : {}),
          };
        });
      } catch (e) {} finally {
        if (inFlightAuxRequests.get(dedupKey) === promise) {
          inFlightAuxRequests.delete(dedupKey);
        }
        if (reqGen === engineGeneration && getSelectedEngine() === reqEngine) {
          set({ historyLoading: false });
        }
      }
    })();
    inFlightAuxRequests.set(dedupKey, promise);
    return promise;
  },
  fetchMoreTradeHistory: async (sid = 'all', pageSize = 500, options = {}) => {
    const st = get();
    const isAll = !sid || sid === 'all';
    const cursor = isAll ? st.historyNextCursor : (st.sessionTradeHistoryId === sid ? st.sessionHistoryNextCursor : null);
    if (!cursor) return;
    return get().fetchTradeHistory(sid, pageSize, { ...options, cursor });
  },
  fetchLogs: async (limit = 50) => {
    const reqGen = engineGeneration;
    const reqEngine = getSelectedEngine();
    try {
      const res = await sessionAPI.logs(limit);
      if (reqGen !== engineGeneration || getSelectedEngine() !== reqEngine) return;
      if (res.data && Array.isArray(res.data)) {
        const incoming = res.data.map(normalizeLog).filter(Boolean);
        set(st => {
          const currentLimit = Math.max(MAX_LOG_LINES, limit);
          const existingLogs = st.logs || [];
          const existingMap = new Map();
          const existingDedupKeys = new Set();

          existingLogs.forEach(l => {
            if (l.id) existingMap.set(l.id, l);
            if (l.dedupKey) existingDedupKeys.add(l.dedupKey);
            existingDedupKeys.add(`${l.ts}::${l.msg}`);
          });

          const result = [...existingLogs];

          incoming.forEach(l => {
            if (l.id && existingMap.has(l.id)) return;
            const dKey = l.dedupKey || `${l.ts}::${l.msg}`;
            if (existingDedupKeys.has(dKey)) return;

            // Fuzzy match for WS vs DB logs (same message, within 3000ms)
            const isDuplicate = result.some(ex =>
              ex.msg === l.msg &&
              Math.abs((ex.ts_ms || 0) - (l.ts_ms || 0)) < 3000
            );

            if (!isDuplicate) {
              existingDedupKeys.add(dKey);
              if (l.id) existingMap.set(l.id, l);
              result.push(l);
            }
          });

          const mergedLogs = result
            .sort((a, b) => (b.ts_ms || 0) - (a.ts_ms || 0))
            .slice(0, currentLimit);
          const udsBal = extractUdsBalanceFromLogs(mergedLogs, st.lastUdsBalanceReason, st.lastUdsBalanceTs);
          return {
            logs: mergedLogs,
            logLimit: currentLimit,
            lastUdsBalanceReason: udsBal.reason,
            lastUdsBalanceTs: udsBal.ts,
          };
        });
      }
    } catch (e) {}
  },
  updateStats: (updates) => set((st) => {
    // BOLT: Session Stickiness Logic.
    // We defensively protect the session state and critical metrics during transient 'Resuming' windows,
    // while trusting explicit _authoritative snapshots (e.g. GET /session/status) to clear closed trades cleanly.
    const isAuthoritative = updates?._authoritative === true;
    const age = Date.now() - (st.lastAuthoritativeUpdateTs || 0);
    const inFocusTransition = (Date.now() - (st._lastFocusChangeTs || 0)) < 2500;
    const isResuming = !isAuthoritative && (st.isThrottled || st.wsStatus !== 'live' || st.isSyncingOnResume || (age > 15000 && st.sessionActive));
    const isStopped = updates.status === 'stopped' || updates.running === false;
    const sessionCurrentlyActive = isStopped ? false : (updates.sessionActive !== undefined ? !!updates.sessionActive : st.sessionActive);
    const incomingSid = updates.strategyId || updates.strategy_id;
    const isNewSessionId = Boolean(sessionCurrentlyActive && !isStopped && incomingSid && st.strategyId && incomingSid !== st.strategyId);
    const cachedTradesMap = isNewSessionId ? {} : (st.lastKnownPnl?.trades || {});

    // SEC: Defensive Merge Pattern. Never overwrite store keys with undefined.
    const merged = { ...st };
    Object.entries(updates).forEach(([key, value]) => {
      if (key === '_authoritative' || key === 'lastSession') return;
      if (value !== undefined && (key !== 'config' || (value && typeof value === 'object' && !Array.isArray(value)))) merged[key] = value;
    });
    if (updates.lastSession !== undefined) {
      merged.statusLastSession = sessionCurrentlyActive && !isStopped ? null : (updates.lastSession || null);
    } else if (sessionCurrentlyActive && !isStopped) {
      merged.statusLastSession = null;
    }

    if (incomingSid && sessionCurrentlyActive && !isStopped) {
      merged.strategyId = incomingSid;
    } else if (isStopped) {
      merged.strategyId = null;
    }

    // Handle key variations
    const nextPnl = updates.totalPnl ?? updates.total_pnl;
    if (nextPnl !== undefined) merged.totalPnl = nextPnl;

    const currentActiveTrades = isNewSessionId ? [] : (Array.isArray(st.activeTrades) ? st.activeTrades : []);
    const currentScannerResults = Array.isArray(st.scannerResults) ? st.scannerResults : [];
    const currentTradeHistory = Array.isArray(st.tradeHistory) ? st.tradeHistory : [];

    const incomingActiveList = Array.isArray(updates.activeTrades) ? updates.activeTrades : null;
    const hasUnpricedCachedTrade = !isStopped && sessionCurrentlyActive && Boolean(
      incomingActiveList &&
      incomingActiveList.length > 0 &&
      incomingActiveList.some((t) => {
        const idKey = t.id ? String(t.id) : null;
        const symKey = t.symbol ? String(t.symbol) : null;
        const cached = (idKey && cachedTradesMap[idKey]) || (symKey && cachedTradesMap[symKey]);
        const existing = currentActiveTrades.find((x) => (x.id && x.id === t.id) || (x.symbol && x.symbol === t.symbol));
        if (!isTradeUnpricedZero(t, existing || cached)) return false;
        return (cached && toNumber(cached.pnl, 0) !== 0) || (existing && toNumber(existing.pnl, 0) !== 0);
      })
    );
    const isUnpricedSnapshot = !isStopped && sessionCurrentlyActive && Boolean(
      incomingActiveList &&
      incomingActiveList.length > 0 &&
      (
        hasUnpricedCachedTrade ||
        (
          incomingActiveList.every((t) => {
            const idKey = t.id ? String(t.id) : null;
            const symKey = t.symbol ? String(t.symbol) : null;
            const cached = (idKey && cachedTradesMap[idKey]) || (symKey && cachedTradesMap[symKey]);
            const existing = currentActiveTrades.find((x) => (x.id && x.id === t.id) || (x.symbol && x.symbol === t.symbol));
            return isTradeUnpricedZero(t, existing || cached);
          }) &&
          (
            st.isEngineSwitching ||
            !st.initialStatusLoaded ||
            toNumber(st.lastKnownPnl?.activePnl, 0) !== 0 ||
            toNumber(st.activePnl, 0) !== 0 ||
            currentActiveTrades.some(t => toNumber(t.pnl, 0) !== 0)
          )
        )
      )
    );

    const isEngineSwitchCommit = Boolean(isAuthoritative && st.isEngineSwitching && !isUnpricedSnapshot);
    const hasAuthoritativeTradesArray = Boolean(isAuthoritative && Array.isArray(updates.activeTrades));
    const rawRealizedForEmptyCheck = updates.realizedPnl ?? updates.realized_pnl;
    const prevRealizedForEmptyCheck = toNumber(st.realizedPnl, 0) !== 0 ? st.realizedPnl : toNumber(st.lastKnownPnl?.realizedPnl, 0);
    const isUnconfirmedEmptyResumeRest = Boolean(
      hasAuthoritativeTradesArray &&
      !isStopped &&
      !isNewSessionId &&
      !isEngineSwitchCommit &&
      sessionCurrentlyActive &&
      (st.isSyncingOnResume || inFocusTransition || !st.initialStatusLoaded) &&
      updates.activeTrades.length === 0 &&
      currentActiveTrades.length > 0 &&
      !hasEmptyResumeClosureEvidence({
        incomingEntryCount: updates.entryCount,
        prevEntryCount: st.entryCount,
        incomingRealizedPnl: rawRealizedForEmptyCheck,
        prevRealizedPnl: prevRealizedForEmptyCheck,
        incomingHistory: updates.tradeHistory,
        currentActiveTrades,
        incomingVariantStats: updates.variantStats,
        prevVariantStats: st.variantStats,
        cachedVariants: st.lastKnownPnl?.variants,
      })
    );
    const isAuthoritativeEmptyTrades = Boolean(hasAuthoritativeTradesArray && !isStopped && updates.activeTrades.length === 0 && !isUnconfirmedEmptyResumeRest);
    const holdOpenMetricsOnResume = !isStopped && !isNewSessionId && !isEngineSwitchCommit && !isAuthoritativeEmptyTrades && sessionCurrentlyActive && (st.isSyncingOnResume || inFocusTransition || isUnconfirmedEmptyResumeRest);

    if (isResuming && st.sessionActive && !isNewSessionId) {
       // 1. Session Persistence Guard: ignore sessionActive: false unless backend explicitly says 'stopped'
       if (updates.sessionActive === false && !isStopped) {
          merged.sessionActive = true;
       }

       // 2. Collection Persistence: hold trades/scanner results until non-empty data arrives
       if (Array.isArray(updates.activeTrades)) {
         if (updates.activeTrades.length > 0 || currentActiveTrades.length === 0) {
           merged.activeTrades = updates.activeTrades
             .map(t => normalizeTrade(t, currentActiveTrades.find(x => x.id === t.id || x.symbol === t.symbol), isResuming || isUnpricedSnapshot || holdOpenMetricsOnResume))
             .filter(Boolean)
             .map(t => mergeTradeWithCachedPnl(t, cachedTradesMap, isResuming || isUnpricedSnapshot || holdOpenMetricsOnResume));
         } else {
           merged.activeTrades = currentActiveTrades;
         }
       } else if (currentActiveTrades.length > 0) {
         merged.activeTrades = currentActiveTrades;
       }

       if (Array.isArray(updates.scannerResults)) {
         if (updates.scannerResults.length > 0 || currentScannerResults.length === 0) {
           const prevScannerMap = new Map(currentScannerResults.map(r => [r.symbol, r]));
           merged.scannerResults = updates.scannerResults.map(o => {
             const sym = String(o?.symbol || '').replace(/[^A-Z0-9]/gi, '').substring(0, 20);
             return normalizeOpportunity(o, prevScannerMap.get(sym));
           }).filter(Boolean);
         } else {
           merged.scannerResults = currentScannerResults;
         }
       } else if (currentScannerResults.length > 0) {
         merged.scannerResults = currentScannerResults;
       }

       if (Array.isArray(updates.tradeHistory)) {
         // Merge incoming tradeHistory with local real-time closed trade updates to avoid losing WebSocket tradeHistory prepends
         const incomingMap = new Map(updates.tradeHistory.map(t => [t.id, t]));
         const localUnmatched = currentTradeHistory.filter(lt => !incomingMap.has(lt.id));
         merged.tradeHistory = [...updates.tradeHistory.map(t => normalizeTrade(t, null, isResuming)).filter(Boolean), ...localUnmatched].slice(0, 5000);
       } else if (currentTradeHistory.length > 0) {
         merged.tradeHistory = currentTradeHistory;
       }
    } else {
       // Normal merge (including authoritative REST sync) with cached trade PnL & Est retention on startup/resume snapshots
       if (Array.isArray(updates.activeTrades)) {
         if (isUnconfirmedEmptyResumeRest) {
           merged.activeTrades = currentActiveTrades;
         } else {
           merged.activeTrades = updates.activeTrades
             .map(t => normalizeTrade(t, currentActiveTrades.find(x => x.id === t.id || x.symbol === t.symbol), isUnpricedSnapshot || holdOpenMetricsOnResume))
             .filter(Boolean)
             .map(t => mergeTradeWithCachedPnl(t, cachedTradesMap, isUnpricedSnapshot || holdOpenMetricsOnResume));
         }
       } else if (isNewSessionId) {
         merged.activeTrades = [];
       }
       if (Array.isArray(updates.scannerResults)) {
         const prevScannerMap = new Map(currentScannerResults.map(r => [r.symbol, r]));
         merged.scannerResults = updates.scannerResults.map(o => {
           const sym = String(o?.symbol || '').replace(/[^A-Z0-9]/gi, '').substring(0, 20);
           return normalizeOpportunity(o, prevScannerMap.get(sym));
         }).filter(Boolean);
       }
       if (Array.isArray(updates.tradeHistory)) {
         const existingMap = new Map(currentTradeHistory.map(t => [t.id, t]));
         updates.tradeHistory.forEach(raw => {
           const n = normalizeTrade(raw, existingMap.get(raw?.id), false);
           if (n && n.status !== 'OPEN' && n.status !== 'ENTRY_FAILED') existingMap.set(n.id, n);
         });
         merged.tradeHistory = Array.from(existingMap.values()).sort((a, b) => (b.exit_ts_ms || 0) - (a.exit_ts_ms || 0)).slice(0, 5000);
       }
    }

    // BOLT: Anti-Flicker & Metric Retention Guard across transient updates & unpriced REST snapshots.
    // On an authoritative switch commit (isEngineSwitching) or authoritative status with an explicit
    // empty activeTrades array, accept the real live values directly instead of letting stale
    // localStorage / pre-resume values block real $0.00 metrics for 2.5s.
    const guardZero = !isStopped && !isNewSessionId && !isEngineSwitchCommit && sessionCurrentlyActive && (
      isResuming ||
      isUnpricedSnapshot ||
      holdOpenMetricsOnResume
    );
    const resetBaseline = isNewSessionId || isEngineSwitchCommit;
    if (sessionCurrentlyActive && !isStopped) {
       const prevTotalPnl = resetBaseline ? 0 : (toNumber(st.totalPnl, 0) !== 0 ? st.totalPnl : toNumber(st.lastKnownPnl?.totalPnl, 0));
       const prevRealizedPnl = resetBaseline ? 0 : (toNumber(st.realizedPnl, 0) !== 0 ? st.realizedPnl : toNumber(st.lastKnownPnl?.realizedPnl, 0));
       const prevActivePnl = resetBaseline ? 0 : (toNumber(st.activePnl, 0) !== 0 ? st.activePnl : toNumber(st.lastKnownPnl?.activePnl, 0));
       const prevEntryCount = resetBaseline ? 0 : toNumber(st.entryCount, 0);
       const prevHitCount = resetBaseline ? 0 : toNumber(st.hitCount, 0);
       const prevRiskPct = resetBaseline ? 0 : toNumber(st.totalRiskPct, 0);
       const prevSlUsed = resetBaseline ? 0 : toNumber(st.totalSlUsed, 0);
       const prevEstPnl = resetBaseline ? 0 : toNumber(st.totalEstPnlToRealize, 0);
       const prevVariantStats = resetBaseline ? {} : st.variantStats;

       const incomingActivePnl = updates.activePnl ?? updates.active_pnl;
       const computedMergedActivePnl = Array.isArray(merged.activeTrades)
         ? merged.activeTrades.reduce((sum, t) => sum + toNumber(t?.pnl, 0), 0)
         : undefined;
       const effectiveIncomingActive = (isUnpricedSnapshot && computedMergedActivePnl !== undefined && computedMergedActivePnl !== 0)
         ? computedMergedActivePnl
         : (incomingActivePnl !== undefined && incomingActivePnl !== null ? incomingActivePnl : computedMergedActivePnl);

       merged.activePnl = isAuthoritativeEmptyTrades
         ? 0
         : resolveNonZeroMetric(effectiveIncomingActive, prevActivePnl, guardZero);
       const rawRealizedInput = updates.realizedPnl ?? updates.realized_pnl;
       merged.realizedPnl = resolveNonZeroMetric(
         rawRealizedInput !== undefined && rawRealizedInput !== null
           ? rawRealizedInput
           : (nextPnl !== undefined ? toNumber(nextPnl, 0) - toNumber(merged.activePnl, 0) : undefined),
         prevRealizedPnl,
         guardZero
       );
       const incomingActiveZeroedWithNonZeroCache = Boolean(
         guardZero &&
         prevActivePnl !== 0 &&
         toNumber(incomingActivePnl, 0) === 0 &&
         toNumber(merged.activePnl, 0) !== 0
       );
       const resolvedTotalCandidate = incomingActiveZeroedWithNonZeroCache && nextPnl !== undefined
         ? toNumber(merged.realizedPnl, 0) + toNumber(merged.activePnl, 0)
         : nextPnl;
       merged.totalPnl = resolveNonZeroMetric(resolvedTotalCandidate, prevTotalPnl, guardZero);
       merged.balance = resolveSafeBalance(updates.balance, resetBaseline ? 0 : st.balance, isEngineSwitchCommit);
       merged.totalRiskPct = isAuthoritativeEmptyTrades ? 0 : resolveNonZeroMetric(updates.totalRiskPct, prevRiskPct, guardZero);
       merged.totalSlUsed = isAuthoritativeEmptyTrades ? 0 : resolveNonZeroMetric(updates.totalSlUsed, prevSlUsed, guardZero);
       const incomingEstPnl = updates.totalEstPnlToRealize ?? updates.total_est_pnl_to_realize;
       merged.totalEstPnlToRealize = isAuthoritativeEmptyTrades ? 0 : resolveNonZeroMetric(incomingEstPnl, prevEstPnl, guardZero);
       if (updates.entryCount !== undefined) {
         merged.entryCount = resetBaseline ? toNumber(updates.entryCount, 0) : Math.max(toNumber(updates.entryCount, 0), prevEntryCount);
       } else if (resetBaseline) {
         merged.entryCount = 0;
       }
       if (updates.hitCount !== undefined) {
         merged.hitCount = resetBaseline ? toNumber(updates.hitCount, 0) : Math.max(toNumber(updates.hitCount, 0), prevHitCount);
       } else if (resetBaseline) {
         merged.hitCount = 0;
       }
       if (updates.variantStats !== undefined) {
         merged.variantStats = isEngineSwitchCommit
           ? updates.variantStats
           : resolveVariantStats(updates.variantStats, prevVariantStats, guardZero, {
               activeTrades: merged.activeTrades,
               baseLabel: merged.config?.strategy_label || st.config?.strategy_label,
               cachedTrades: cachedTradesMap,
             });
       } else if (resetBaseline) {
         merged.variantStats = {};
       }
    }

    merged.lastKnownPnl = reconcileLastKnownPnl({
      prevCache: resetBaseline ? createEmptyLastKnownPnl(incomingSid) : st.lastKnownPnl,
      sessionId: merged.strategyId,
      sessionActive: Boolean(merged.sessionActive && !isStopped),
      stopped: isStopped,
      activeTrades: merged.activeTrades,
      variantStats: merged.variantStats,
      totalPnl: merged.totalPnl,
      realizedPnl: merged.realizedPnl,
      activePnl: merged.activePnl,
      entryCount: merged.entryCount,
      hitCount: merged.hitCount,
      totalRiskPct: merged.totalRiskPct,
      totalSlUsed: merged.totalSlUsed,
      totalEstPnlToRealize: merged.totalEstPnlToRealize,
      holdZero: guardZero,
      isAuthoritativeTradeList: Array.isArray(updates.activeTrades) && !isUnconfirmedEmptyResumeRest,
      baseLabel: merged.config?.strategy_label || st.config?.strategy_label,
    });

    if (updates.config && !st.configSyncing) {
      const incomingCfg = updates.config;
      const currentCfg = st.config || defaultConfig;
      const incomingIsDefaultFallback =
        incomingCfg.strategy_label === 'Momentum Strategy' &&
        (!Array.isArray(incomingCfg.strategy_variants) || incomingCfg.strategy_variants.length === 0);
      const currentHasCustomStrategies =
        (currentCfg.strategy_label && currentCfg.strategy_label !== 'Momentum Strategy') ||
        (Array.isArray(currentCfg.strategy_variants) && currentCfg.strategy_variants.length > 0);
      const hasRecentLocalEdit =
        st.lastLocalConfigEditTs && Date.now() - st.lastLocalConfigEditTs < 300000;

      if (incomingIsDefaultFallback && currentHasCustomStrategies) {
        // Prevent uninitialized/restarted server default fallback from wiping out user's active strategies
        merged.config = mergeConfigObjects(incomingCfg, {
          ...currentCfg,
          strategy_label: currentCfg.strategy_label,
          strategy_variants: currentCfg.strategy_variants,
        });
      } else if (!updates.running && !st.sessionActive && hasRecentLocalEdit) {
        // Preserve recent local Settings/Scanner/Variant edits made while session is stopped
        merged.config = mergeConfigObjects(incomingCfg, currentCfg);
      } else {
        merged.config = mergeConfigObjects(currentCfg, incomingCfg);
        // Never allow a partial status update with empty strategy_variants to clobber existing variants unless explicitly intended
        if (
          incomingIsDefaultFallback &&
          Array.isArray(currentCfg.strategy_variants) &&
          currentCfg.strategy_variants.length > 0
        ) {
          merged.config.strategy_label = currentCfg.strategy_label;
          merged.config.strategy_variants = currentCfg.strategy_variants;
        }
      }
    }

    if (isAuthoritative) {
      merged.isSyncing = false;
      merged.isEngineSwitching = false;
      merged.isSyncingOnResume = isUnpricedSnapshot || isUnconfirmedEmptyResumeRest;
      merged.initialStatusLoaded = true;
      if (!isUnpricedSnapshot && !isUnconfirmedEmptyResumeRest) {
        merged._lastFocusChangeTs = 0;
      }
    }
    merged.lastAuthoritativeUpdateTs = isUnconfirmedEmptyResumeRest ? st.lastAuthoritativeUpdateTs : Date.now();

    return merged;
  }),
  resetPaperBalance: async () => {
    try {
      const res = await sessionAPI.resetPaperBalance();
      set({ balance: res.data.balance });
      get().addAlert({ level: 'success', title: 'Balance Reset', message: 'Paper trading balance has been reset to default.' });
    } catch (e) {
      console.error('Failed to reset paper balance:', e);
      get().addAlert({ level: 'error', title: 'Reset Failed', message: 'Could not reset paper balance.' });
    }
  },

  updateActiveTradeConfig: async (tradeId, payload) => {
    try {
      const res = await sessionAPI.updateTradeConfig(tradeId, payload);
      if (res.data && res.data.trade) {
        const updatedTrade = normalizeTrade(res.data.trade);
        if (!updatedTrade) return false;
        set(st => ({
          activeTrades: (st.activeTrades || []).map(t =>
            (t.id === updatedTrade.id || t.symbol === updatedTrade.symbol) ? { ...t, ...updatedTrade } : t
          )
        }));
        get().addAlert({ level: 'success', title: 'Configuration Saved', message: `Successfully updated exit parameters for ${updatedTrade.symbol}.` });
        return true;
      }
      return false;
    } catch (e) {
      console.error('Failed to update active trade config:', e);
      const errMsg = formatApiErrorMessage(e, 'Could not save parameters.');
      get().addAlert({ level: 'error', title: 'Save Failed', message: errMsg });
      throw e;
    }
  },

  updateConfig: (c) => {
    console.log('[Config Trace] updateConfig called with:', c);
    if (c.trading_mode) {
      localStorage.setItem(engineStorageKey('global_trading_mode'), c.trading_mode);
    }
    if (c.debug_mode !== undefined && typeof localStorage !== 'undefined') {
      localStorage.setItem('global_debug_mode', String(c.debug_mode));
    }
    set((st) => {
      const nextConfig = deepMerge(st.config, c);
      const nextSessionList = Array.isArray(st.sessionList) && st.sessionList.length > 0 && st.strategyId
        ? st.sessionList.map((s) => s.id === st.strategyId ? { ...s, strategy_label: nextConfig.strategy_label || s.strategy_label, config: deepMerge(s.config || {}, nextConfig) } : s)
        : st.sessionList;
      return {
        config: nextConfig,
        sessionList: nextSessionList,
        lastLocalConfigEditTs: Date.now(),
      };
    });
  },

  patchConfig: async (patch) => {
    const st = get();
    const prevConfig = st.config;
    const prevSessionList = st.sessionList;
    console.log('[Config Trace] patchConfig initiating:', patch);
    if (patch.trading_mode && typeof localStorage !== 'undefined') {
      localStorage.setItem(engineStorageKey('global_trading_mode'), patch.trading_mode);
    }
    if (patch.debug_mode !== undefined && typeof localStorage !== 'undefined') {
      localStorage.setItem('global_debug_mode', String(patch.debug_mode));
    }
    const newConfig = mergeConfigObjects(st.config, patch);

    // Only persist draft to sessionStorage when no live session is active so we don't clobber New Session drafts
    if (!st.sessionActive) {
      try {
        if (typeof sessionStorage !== 'undefined') {
          sessionStorage.setItem(engineStorageKey('config_draft'), JSON.stringify(newConfig));
        }
      } catch (e) {}
    }

    const nextSessionList = Array.isArray(st.sessionList) && st.sessionList.length > 0 && st.strategyId
      ? st.sessionList.map((s) => s.id === st.strategyId ? { ...s, strategy_label: newConfig.strategy_label || s.strategy_label, config: mergeConfigObjects(s.config || {}, newConfig) } : s)
      : st.sessionList;

    // Update local state immediately for instant feedback
    set({
      config: newConfig,
      sessionList: nextSessionList,
      configSyncing: true,
      lastLocalConfigEditTs: Date.now(),
    });

    // Resolve target session ID (active strategyId, or most recent session from sessionList, or default-session)
    const targetId =
      st.strategyId ||
      (Array.isArray(st.sessionList) && st.sessionList[0]?.id) ||
      'default-session';

    if (targetId) {
      try {
        console.log('[Config Trace] Syncing patch to backend session:', targetId);
        const res = await sessionAPI.update(targetId, patch);
        console.log('[Config Trace] Sync successful:', res?.data);
        // Record whitelisted trading parameter diffs (Dynamic R:R ratchets, limits, risk, signals, watchlist)
        try {
          if (typeof sessionAPI.recordPromotionEvent === 'function') {
            const diffPayloads = computeStrategyConfigDiffs(prevConfig, newConfig, {
              mode: getSelectedEngine() || newConfig.trading_mode || (newConfig.paper_mode ? 'paper' : 'live'),
              source: 'session_update',
            });
            for (let i = 0; i < diffPayloads.length; i++) {
              sessionAPI.recordPromotionEvent(diffPayloads[i]).catch(() => {});
            }
          }
        } catch (_) {}
      } catch (e) {
        console.error("[Store] Failed to patch config on backend", e);
        set({
          config: prevConfig,
          sessionList: prevSessionList,
        });
        if (!st.sessionActive) {
          try {
            if (typeof sessionStorage !== 'undefined' && prevConfig) {
              sessionStorage.setItem(engineStorageKey('config_draft'), JSON.stringify(prevConfig));
            }
          } catch (_) {}
        }
        const errMsg = formatApiErrorMessage(e, 'Could not persist configuration change to backend.');
        get().addAlert({ level: 'error', title: 'Update Failed', message: errMsg });
      } finally {
        set({ configSyncing: false, lastLocalConfigEditTs: Date.now() });
      }
    } else {
      set({ configSyncing: false });
    }
  },

  addToWatchlist: async (symbol, targetStrategyLabel = null) => {
    const sym = String(symbol || '').trim().toUpperCase();
    if (!sym || !sym.endsWith('USDT')) return false;

    const st = get();
    const variants = Array.isArray(st.config?.strategy_variants) ? [...st.config.strategy_variants] : [];
    const isVariant = targetStrategyLabel && targetStrategyLabel !== st.config?.strategy_label && targetStrategyLabel !== 'Base Strategy';
    const variantIdx = isVariant ? variants.findIndex(v => v.strategy_label === targetStrategyLabel) : -1;

    const targetConfig = variantIdx >= 0 ? variants[variantIdx] : st.config;
    const currentSymbols = Array.isArray(targetConfig?.symbols) ? [...targetConfig.symbols] : [];
    if (currentSymbols.includes(sym)) return true; // Already present

    const limit = Number(targetConfig?.watchlist_max_symbols) || 0;
    let nextSymbols = [...currentSymbols];

    if (limit > 0 && nextSymbols.length >= limit) {
      // Find a symbol that is NOT in an active position to replace
      const activeSyms = new Set((st.activeTrades || []).map(t => t.symbol));
      const replaceableIndex = nextSymbols.findIndex(s => !activeSyms.has(s));
      if (replaceableIndex !== -1) {
        nextSymbols.splice(replaceableIndex, 1, sym);
      } else {
        // All symbols have active positions, take only the first limit or replace
        nextSymbols = [sym];
      }
    } else {
      nextSymbols.push(sym);
    }

    if (variantIdx >= 0) {
      variants[variantIdx] = {
        ...variants[variantIdx],
        symbols: nextSymbols
      };
      await st.patchConfig({ strategy_variants: variants });
    } else {
      await st.patchConfig({ symbols: nextSymbols });
    }

    get().addAlert({
      level: 'success',
      title: 'Watchlist Updated',
      message: `Added ${sym} to Static Watchlist${limit > 0 ? ` (Limit: ${limit})` : ''}${targetStrategyLabel ? ` for ${targetStrategyLabel}` : ''}.`
    });
    return true;
  },

  importBulkToWatchlist: async (symbolsToImport = [], targetStrategyLabel = null) => {
    if (!Array.isArray(symbolsToImport) || symbolsToImport.length === 0) return false;

    const validSymbols = Array.from(new Set(
      symbolsToImport
        .map(s => String(s || '').trim().toUpperCase())
        .filter(s => s && s.endsWith('USDT'))
    ));

    if (validSymbols.length === 0) return false;

    const st = get();
    const variants = Array.isArray(st.config?.strategy_variants) ? [...st.config.strategy_variants] : [];
    const isVariant = targetStrategyLabel && targetStrategyLabel !== st.config?.strategy_label && targetStrategyLabel !== 'Base Strategy';
    const variantIdx = isVariant ? variants.findIndex(v => v.strategy_label === targetStrategyLabel) : -1;

    const targetConfig = variantIdx >= 0 ? variants[variantIdx] : st.config;
    const currentSymbols = Array.isArray(targetConfig?.symbols) ? [...targetConfig.symbols] : [];

    const newSymbols = validSymbols.filter(s => !currentSymbols.includes(s));
    if (newSymbols.length === 0) {
      get().addAlert({
        level: 'info',
        title: 'Watchlist Unchanged',
        message: `All selected symbols are already present in ${targetStrategyLabel || st.config?.strategy_label || 'Base Strategy'} static watchlist.`
      });
      return true;
    }

    const limit = Number(targetConfig?.watchlist_max_symbols) || 0;
    let combinedSymbols = [...currentSymbols, ...newSymbols];

    if (limit > 0 && combinedSymbols.length > limit) {
      const activeSyms = new Set((st.activeTrades || []).map(t => t.symbol));
      const inPos = combinedSymbols.filter(s => activeSyms.has(s));
      const notInPos = combinedSymbols.filter(s => !activeSyms.has(s));
      combinedSymbols = Array.from(new Set([...inPos, ...notInPos])).slice(0, limit);
    }

    if (variantIdx >= 0) {
      variants[variantIdx] = {
        ...variants[variantIdx],
        symbols: combinedSymbols
      };
      await st.patchConfig({ strategy_variants: variants });
    } else {
      await st.patchConfig({ symbols: combinedSymbols });
    }

    get().addAlert({
      level: 'success',
      title: 'Bulk Import Successful',
      message: `Successfully imported ${newSymbols.length} symbol${newSymbols.length === 1 ? '' : 's'} into ${targetStrategyLabel || st.config?.strategy_label || 'Base Strategy'} static watchlist.`
    });
    return true;
  },

  removeFromWatchlist: async (symbol, targetStrategyLabel = null) => {
    const sym = String(symbol || '').trim().toUpperCase();
    const st = get();
    const variants = Array.isArray(st.config?.strategy_variants) ? [...st.config.strategy_variants] : [];
    const isVariant = targetStrategyLabel && targetStrategyLabel !== st.config?.strategy_label && targetStrategyLabel !== 'Base Strategy';
    const variantIdx = isVariant ? variants.findIndex(v => v.strategy_label === targetStrategyLabel) : -1;

    if (variantIdx >= 0) {
      const currentSymbols = Array.isArray(variants[variantIdx]?.symbols) ? [...variants[variantIdx].symbols] : [];
      const nextSymbols = currentSymbols.filter(s => s !== sym);
      variants[variantIdx] = {
        ...variants[variantIdx],
        symbols: nextSymbols
      };
      await st.patchConfig({ strategy_variants: variants });
    } else {
      const currentSymbols = Array.isArray(st.config?.symbols) ? [...st.config.symbols] : [];
      const nextSymbols = currentSymbols.filter(s => s !== sym);
      await st.patchConfig({ symbols: nextSymbols });
    }

    get().addAlert({
      level: 'info',
      title: 'Symbol Removed',
      message: `Removed ${sym} from Static Watchlist${targetStrategyLabel ? ` for ${targetStrategyLabel}` : ''}.`
    });
    return true;
  },

  availableSymbols: [],
  availableSymbolsLoading: false,
  availableSymbolsFetchedAt: 0,
  availableSymbolsHtfIncluded: false,
  availableSymbolsMeta: { total: 0, tradfi_count: 0, crypto_count: 0 },

  fetchAvailableSymbols: async (force = false, options = {}) => {
    const st = get();
    const now = Date.now();
    const wantsHtf = Boolean(options?.includeHtfCross || st.config?.htf_ema_cross_catalog_enabled);
    const needsUpgradeToHtf = wantsHtf && !st.availableSymbolsHtfIncluded;
    // 2-minute client TTL to avoid redundant fetches while keeping live prices fresh
    if (!force && !needsUpgradeToHtf && st.availableSymbols.length > 0 && now - (st.availableSymbolsFetchedAt || 0) < 120000) {
      return st.availableSymbols;
    }
    if (st.availableSymbolsLoading) return st.availableSymbols;

    set({ availableSymbolsLoading: true });
    try {
      const res = await sessionAPI.getSymbols(Boolean(options?.includeNonUsdt), wantsHtf);
      const data = res?.data || {};
      const list = Array.isArray(data.symbols) ? data.symbols : [];
      set({
        availableSymbols: list,
        availableSymbolsFetchedAt: Date.now(),
        availableSymbolsHtfIncluded: Boolean(data.htf_cross_included ?? wantsHtf),
        availableSymbolsMeta: {
          total: Number(data.total ?? list.length),
          tradfi_count: Number(data.tradfi_count ?? list.filter((s) => s.assetClass === 'tradfi').length),
          crypto_count: Number(data.crypto_count ?? list.filter((s) => s.assetClass !== 'tradfi').length),
        },
        availableSymbolsLoading: false,
      });
      return list;
    } catch (err) {
      set({ availableSymbolsLoading: false });
      return get().availableSymbols;
    }
  },

  setWatchlistLimit: async (maxSymbols, targetStrategyLabel = null) => {
    const limit = Math.max(0, parseInt(maxSymbols, 10) || 0);
    const st = get();
    const variants = Array.isArray(st.config?.strategy_variants) ? [...st.config.strategy_variants] : [];
    const isVariant = targetStrategyLabel && targetStrategyLabel !== st.config?.strategy_label && targetStrategyLabel !== 'Base Strategy';
    const variantIdx = isVariant ? variants.findIndex(v => v.strategy_label === targetStrategyLabel) : -1;

    const targetConfig = variantIdx >= 0 ? variants[variantIdx] : st.config;
    const currentSymbols = Array.isArray(targetConfig?.symbols) ? [...targetConfig.symbols] : [];
    let nextSymbols = currentSymbols;

    if (limit > 0 && currentSymbols.length > limit) {
      const activeSyms = new Set((st.activeTrades || []).map(t => t.symbol));
      const inPos = currentSymbols.filter(s => activeSyms.has(s));
      const notInPos = currentSymbols.filter(s => !activeSyms.has(s));
      nextSymbols = [...inPos, ...notInPos].slice(0, limit);
    }

    if (variantIdx >= 0) {
      variants[variantIdx] = {
        ...variants[variantIdx],
        watchlist_max_symbols: limit,
        symbols: nextSymbols,
      };
      await st.patchConfig({ strategy_variants: variants });
    } else {
      await st.patchConfig({
        watchlist_max_symbols: limit,
        symbols: nextSymbols
      });
    }
    get().addAlert({
      level: 'info',
      title: 'Watchlist Capacity Updated',
      message: `${targetStrategyLabel ? `${targetStrategyLabel}: ` : ''}${limit > 0 ? `limit set to ${limit} symbol${limit === 1 ? '' : 's'}` : 'capacity set to unlimited'}.`
    });
  },

  setWatchlistScheduler: async (settings, targetStrategyLabel = null) => {
    const st = get();
    const variants = Array.isArray(st.config?.strategy_variants) ? [...st.config.strategy_variants] : [];
    const isVariant = targetStrategyLabel && targetStrategyLabel !== st.config?.strategy_label && targetStrategyLabel !== 'Base Strategy';
    const variantIdx = isVariant ? variants.findIndex(v => v.strategy_label === targetStrategyLabel) : -1;

    if (variantIdx >= 0) {
      variants[variantIdx] = {
        ...variants[variantIdx],
        ...settings,
      };
      await st.patchConfig({ strategy_variants: variants });
    } else {
      await st.patchConfig(settings);
    }

    if (settings.watchlist_locked !== undefined) {
      get().addAlert({
        level: settings.watchlist_locked ? 'warn' : 'success',
        title: settings.watchlist_locked ? 'Watchlist Locked' : 'Watchlist Unlocked',
        message: settings.watchlist_locked ? 'Watchlist is locked: automated rotation is paused.' : 'Watchlist unlocked for dynamic changes.'
      });
    } else if (settings.watchlist_auto_rotate !== undefined) {
      get().addAlert({
        level: 'info',
        title: 'Scheduler Updated',
        message: settings.watchlist_auto_rotate ? 'Auto-rotate scheduler activated.' : 'Auto-rotate scheduler deactivated.'
      });
    }
  },

  rotateWatchlistNow: async (targetStrategyLabel = null) => {
    const st = get();
    const variants = Array.isArray(st.config?.strategy_variants) ? [...st.config.strategy_variants] : [];
    const isVariant = targetStrategyLabel && targetStrategyLabel !== st.config?.strategy_label && targetStrategyLabel !== 'Base Strategy';
    const variantIdx = isVariant ? variants.findIndex(v => v.strategy_label === targetStrategyLabel) : -1;
    const targetConfig = variantIdx >= 0 ? { ...st.config, ...variants[variantIdx] } : st.config;

    if (targetConfig?.watchlist_locked) {
      get().addAlert({
        level: 'warn',
        title: 'Watchlist Locked',
        message: 'Cannot rotate while Watchlist is locked. Unlock to allow rotation.'
      });
      return false;
    }

    const labelKey = variantIdx >= 0 ? targetStrategyLabel : (st.config?.strategy_label || 'Base Strategy');
    const variantOpps = st.variantScannerResults?.[labelKey];
    const catalogBySym = new Map((st.availableSymbols || []).map(item => [item.symbol, item]));
    const rawPool = Array.isArray(variantOpps) && variantOpps.length > 0
      ? variantOpps
      : (Array.isArray(st.scannerResults) && st.scannerResults.length > 0 ? st.scannerResults : (st.availableSymbols || []));
    const scannerOpps = rawPool.map(o => {
      if (!o?.symbol) return o;
      const cat = catalogBySym.get(o.symbol);
      if (cat?.htf_ema_cross && !o.htf_ema_cross_perf && !o.htf_ema_cross) {
        return { ...o, htf_ema_cross: cat.htf_ema_cross };
      }
      return o;
    });
    const currentSymbols = new Set(Array.isArray(targetConfig?.symbols) ? targetConfig.symbols : []);
    const activeSymbols = new Set((st.activeTrades || []).map(t => t.symbol));
    const minScore = targetConfig?.watchlist_min_score || 70;
    const rotateMode = targetConfig?.watchlist_rotate_mode || 'score';

    if (rotateMode === 'macd_div_conv') {
      const macdIntervalRaw = targetConfig?.macd_watchlist_interval ?? st.config?.macd_watchlist_interval ?? 'default';
      const macdInterval = (!macdIntervalRaw || macdIntervalRaw === 'default')
        ? (targetConfig?.scan_interval || st.config?.scan_interval || '15m')
        : macdIntervalRaw;
      const macdMode = targetConfig?.macd_watchlist_mode ?? st.config?.macd_watchlist_mode ?? 'all';
      const macdMinScore = Number(targetConfig?.macd_watchlist_min_score ?? st.config?.macd_watchlist_min_score ?? 55);
      const macdPivotWindow = Number(targetConfig?.macd_watchlist_pivot_window ?? st.config?.macd_watchlist_pivot_window ?? 3);
      const entrySideRaw = String(targetConfig?.entry_side ?? st.config?.entry_side ?? 'both').toLowerCase();
      const directionParam = entrySideRaw === 'long' ? 'LONG' : entrySideRaw === 'short' ? 'SHORT' : 'all';

      let macdCandidate = null;
      try {
        const res = await sessionAPI.getMacdRanks({
          interval: macdInterval,
          mode: macdMode,
          direction: directionParam,
          minScore: macdMinScore,
          pivotWindow: macdPivotWindow,
          limit: 30,
        });
        const ranks = Array.isArray(res?.data?.ranks) ? res.data.ranks : [];
        macdCandidate = ranks.find(
          (r) => r?.symbol && !currentSymbols.has(r.symbol) && !activeSymbols.has(r.symbol)
        ) || null;
      } catch {
        macdCandidate = null;
      }

      if (!macdCandidate) {
        const fallback = scannerOpps.find(
          (o) => o?.macd_pattern && !currentSymbols.has(o.symbol) && !activeSymbols.has(o.symbol)
        );
        if (fallback) {
          macdCandidate = { symbol: fallback.symbol, ...fallback.macd_pattern };
        }
      }

      if (!macdCandidate) {
        get().addAlert({
          level: 'info',
          title: 'No MACD Pattern Candidate',
          message: `No external symbols currently match MACD Div/Conv (${macdInterval}, score >= ${macdMinScore}).`
        });
        return false;
      }

      await st.addToWatchlist(macdCandidate.symbol, variantIdx >= 0 ? targetStrategyLabel : null);
      get().addAlert({
        level: 'success',
        title: 'Rotated via MACD Div/Conv',
        message: `Promoted ${macdCandidate.symbol} (${macdCandidate.shortLabel || macdCandidate.pattern} · ${macdCandidate.direction} · ${macdCandidate.score}/100) into ${labelKey}.`
      });
      return true;
    }

    const preferFresh = (targetConfig?.htf_ema_cross_prefer_fresh ?? st.config?.htf_ema_cross_prefer_fresh) !== false;
    const freshnessFilter = targetConfig?.watchlist_htf_freshness_filter ?? st.config?.watchlist_htf_freshness_filter ?? (preferFresh ? 'non_stale' : 'all');
    const directionFilter = targetConfig?.watchlist_htf_direction_filter ?? st.config?.watchlist_htf_direction_filter ?? 'all';
    const minHtfScore = Number(targetConfig?.watchlist_htf_min_score ?? st.config?.watchlist_htf_min_score ?? 55);

    const candidate = pickBestRotationCandidate(scannerOpps, {
      rotateMode,
      preferFresh,
      freshnessFilter,
      directionFilter,
      minHtfScore,
      currentSymbols,
      activeSymbols,
      minScore,
    });

    if (!candidate) {
      get().addAlert({
        level: 'info',
        title: 'No Rotation Candidate',
        message: 'No external favorable opportunities currently meet rotation criteria.'
      });
      return false;
    }

    await st.addToWatchlist(candidate.symbol, variantIdx >= 0 ? targetStrategyLabel : null);
    const htfInfo = formatHtfCrossCompact(extractHtfEmaCross(candidate));
    if (htfInfo && rotateMode === 'htf_ema_cross') {
      get().addAlert({
        level: 'success',
        title: 'Rotated via HTF EMA Cross',
        message: `Promoted ${candidate.symbol} (${htfInfo.label}) into ${labelKey}.`
      });
    }
    return true;
  },
  
  ws: null, reconnectAttempts: 0, wsError: null, apiError: null,
  setWsError: (wsError) => set({ wsError }),
  clearWsError: () => set({ wsError: null }),
  setApiError: (apiError) => set({ apiError }),
  clearApiError: () => set({ apiError: null }),
  connectWS: () => {
    if (get().ws) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      set({ wsStatus: get().sessionActive ? 'reconnecting' : 'offline', wsError: null });
      return;
    }
    const activeEngine = getSelectedEngine();
    const wsGen = engineGeneration;
    set({ wsStatus: 'connecting' });
    // DEPLOY-04: Match the WebSocket protocol to the page protocol.
    // Use wss:// on HTTPS pages and ws:// on HTTP (dev) pages. Forcing wss://
    // unconditionally breaks local dev where the Vite server is plain HTTP,
    // causing "can't establish a connection to wss://localhost:3000".
    const wsProto = window.location.protocol === 'https:' ? 'wss' : 'ws';
    const isDevPreview = typeof window !== 'undefined' && 
      (window.location.hostname.includes('.run.app') || 
       window.location.hostname.includes('googleusercontent.com') ||
       window.location.hostname === 'localhost' ||
       window.location.hostname === '127.0.0.1');

    let u;
    if (activeEngine) {
      u = `${wsProto}://${window.location.host}${enginePath(activeEngine)}/session/ws?engine=${activeEngine}`;
    } else if (isDevPreview || !import.meta.env.VITE_WS_URL) {
      u = `${wsProto}://${window.location.hostname === 'localhost' ? 'localhost:3000' : window.location.host}/session/ws`;
    } else {
      u = normalizeUrl(import.meta.env.VITE_WS_URL, wsProto);
      if (u && !u.includes('/session/ws')) u = u.replace(/\/$/, '') + '/session/ws';
    }

    const ak = localStorage.getItem('MOMENTUM_ADMIN_API_KEY');
    // SENTINEL: Use sub-protocol for auth instead of query parameter to prevent credential leakage in logs
    const ws = new WebSocket(u, ak || []);
    ws.onopen = () => {
      if (get().ws !== ws || wsGen !== engineGeneration || getSelectedEngine() !== activeEngine) {
        try { ws.close(1000, 'Stale Engine'); } catch (_) {}
        return;
      }
      if (wsErrorDebounceTimeout) {
        clearTimeout(wsErrorDebounceTimeout);
        wsErrorDebounceTimeout = null;
      }
      if (wsReconnectTimeout) {
        clearTimeout(wsReconnectTimeout);
        wsReconnectTimeout = null;
      }

      const sessionActive = get().sessionActive;
      resumeBarrier.resetServerClock();
      resumeBarrier.clearBarrier();
      set({
        wsStatus: 'live',
        wsError: null,
        reconnectAttempts: 0,
        isSyncingOnResume: sessionActive, // Start sync feedback on reconnect if session is active
        ...(sessionActive ? { _lastFocusChangeTs: Date.now() } : {}),
      });
      if (get().isThrottled) {
        ws.send(JSON.stringify({ type: 'set_active', active: false }));
      } else if (sessionActive) {
        // Arm resume barrier on reconnect so any partial/unpriced tick frames arriving before the
        // authoritative status snapshot are dropped cleanly instead of flashing zeroed metrics.
        const resumeSeq = resumeBarrier.beginResume(Date.now());
        ws.send(JSON.stringify({ type: 'set_active', active: true, resync: true, resumeSeq }));
      } else {
        ws.send(JSON.stringify({ type: 'set_active', active: true }));
      }
      // Sync view-density stream profile so backend suppresses unused scanner/log/monitoring frames at source
      const streamProfile = getClientStreamProfile(get().viewMode);
      ws.send(JSON.stringify({ type: 'set_client_profile', ...streamProfile }));

      // Re-apply active view focus subscriptions after reconnect so focused views stay synced
      const subs = get()._subscriptions;
      if (!get().isThrottled && subs && (subs.trades.size > 0 || subs.strategies.size > 0 || subs.scannerSymbols.size > 0)) {
        get()._syncFocusToBackend();
      }

      // SRE: Optimize resume overhead. Avoid heavy multi-endpoint REST bursts on every quick tab resume,
      // and skip hidden history/analytics/log fetches in reduced density modes (50%–95%).
      const now = Date.now();
      const reductionPct = getViewReductionPct(get().viewMode);
      if (reductionPct < 50 && (now - lastAuxFetchTs > 60000 || !get().tradeHistory?.length)) {
        lastAuxFetchTs = now;
        if (typeof get().fetchTradeHistory === 'function') get().fetchTradeHistory('all');
        if (typeof get().fetchAnalytics === 'function') get().fetchAnalytics();
        if (streamProfile.logsEnabled && typeof get().fetchLogs === 'function') get().fetchLogs();
      }
    };
    ws.onerror = (e) => {
      if (get().ws !== ws || wsGen !== engineGeneration || getSelectedEngine() !== activeEngine) return;
      console.warn('[WebSocket] Connection failed or error occurred:', e);
      // SRE: Grace period debounce. On initial error during reconnect, keep 'reconnecting'
      // to avoid alarm fatigue; only escalate to 'error' if attempts reach 3 or grace timer expires.
      if (get().reconnectAttempts >= 3) {
        set({
          wsStatus: 'error',
          wsError: {
            message: 'WebSocket connection failed or was rejected. Real-time updates and live market stream are unavailable.',
            timestamp: Date.now()
          }
        });
      }
    };
    let lsu = 0;
    let logBuffer = [];
    let logBufferTimeout = null;

    const applyTickPayload = (d, nowTs) => {
      if (wsGen !== engineGeneration || getSelectedEngine() !== activeEngine) return;
      if (get().isThrottled || get().isEngineSwitching) return;
      if (get().isSyncingOnResume) {
        console.log(`[Store] Received tick. Checking PnL readiness.`);
      }
      set((st) => {
        const inFocusTransition = (nowTs - (st._lastFocusChangeTs || 0)) < 2500;
        const isResuming = st.isSyncingOnResume || inFocusTransition;
        const hasTargetedFocus = (st._subscriptions?.trades?.size || 0) > 0 || (st._subscriptions?.strategies?.size || 0) > 0 || inFocusTransition;
        const currentActiveTrades = Array.isArray(st.activeTrades) ? st.activeTrades : [];
        const cachedTradesMap = st.lastKnownPnl?.trades || {};
        let nt = currentActiveTrades;
        if (Array.isArray(d.trades)) {
          if (d.trades.length > 0) {
            const m = new Map(currentActiveTrades.map(t => [t.id, t]));
            d.trades.forEach(t => {
              const p = m.get(t.id);
              const n = normalizeTrade(t, p, isResuming);
              if (n) m.set(t.id, mergeTradeWithCachedPnl(n, cachedTradesMap, isResuming));
            });
            // Only prune missing trades on an unfiltered full heartbeat snapshot
            if (d._heartbeat && !hasTargetedFocus) {
              const ids = new Set(d.trades.map(t => t.id));
              for (const id of m.keys()) if (!ids.has(id)) m.delete(id);
            }
            nt = Array.from(m.values());
          } else if (d._heartbeat && !isResuming && !hasTargetedFocus) {
            // Authoritative clear ONLY on unfiltered heartbeat ticks; delta ticks emit [] when prices are unchanged
            nt = [];
          }
        }

        // Trade closure detection on tick/heartbeat: if an active trade was removed, refresh details
        if (currentActiveTrades.length > nt.length) {
          triggerDetailRefresh(get, false, false);
        }

        // BOLT: Prevent flickering during config sync. If local state is in-flight, ignore config updates from ticks.
        let nextConfig = st.config;
        if (d.config) {
          if (st.configSyncing) {
            console.log('[Config Trace] Ignoring incoming config tick (sync in progress)');
            nextConfig = st.config;
          } else {
            nextConfig = deepMerge(st.config, d.config);
          }
        }

        const nextPnl = d.total_pnl ?? d.totalPnl;
        const incomingActiveTick = d.active_pnl ?? d.activePnl;
        const isAuthoritativeEmptyHeartbeat = Boolean(d._heartbeat && !isResuming && !hasTargetedFocus && Array.isArray(d.trades) && d.trades.length === 0);
        const hasUnpricedCachedTickTrade = Array.isArray(d.trades) && d.trades.length > 0 &&
          d.trades.some((t) => {
            const idKey = t.id ? String(t.id) : null;
            const symKey = t.symbol ? String(t.symbol) : null;
            const cached = (idKey && cachedTradesMap[idKey]) || (symKey && cachedTradesMap[symKey]);
            const existing = currentActiveTrades.find((x) => (x.id && x.id === t.id) || (x.symbol && x.symbol === t.symbol));
            if (!isTradeUnpricedZero(t, existing || cached)) return false;
            return (cached && toNumber(cached.pnl, 0) !== 0) || (existing && toNumber(existing.pnl, 0) !== 0);
          });
        const incomingTradesUnpriced = Array.isArray(d.trades) && d.trades.length > 0 && d.trades.every((t) => {
          const idKey = t.id ? String(t.id) : null;
          const symKey = t.symbol ? String(t.symbol) : null;
          const cached = (idKey && cachedTradesMap[idKey]) || (symKey && cachedTradesMap[symKey]);
          const existing = currentActiveTrades.find((x) => (x.id && x.id === t.id) || (x.symbol && x.symbol === t.symbol));
          return isTradeUnpricedZero(t, existing || cached);
        });
        const emptyOrUnpricedTrades = !Array.isArray(d.trades) || d.trades.length === 0 || incomingTradesUnpriced || hasUnpricedCachedTickTrade;
        const hasCachedActive = toNumber(st.activePnl, 0) !== 0 || toNumber(st.lastKnownPnl?.activePnl, 0) !== 0 || currentActiveTrades.some(t => toNumber(t.pnl, 0) !== 0);
        const activeDroppedToZeroOnResume = Boolean(
          nt.length > 0 &&
          !isAuthoritativeEmptyHeartbeat &&
          hasCachedActive &&
          (incomingActiveTick === undefined || toNumber(incomingActiveTick, 0) === 0) &&
          emptyOrUnpricedTrades
        );
        const isUnpricedResumeTick = Boolean(
          (st.isSyncingOnResume || inFocusTransition || incomingTradesUnpriced || hasUnpricedCachedTickTrade) &&
          nt.length > 0 &&
          (
            hasUnpricedCachedTickTrade ||
            activeDroppedToZeroOnResume ||
            (
              emptyOrUnpricedTrades &&
              toNumber(nextPnl, 0) === 0 &&
              (toNumber(st.totalPnl, 0) !== 0 || toNumber(st.lastKnownPnl?.totalPnl, 0) !== 0 || hasCachedActive)
            )
          )
        );
        const computedNtActivePnl = nt.reduce((sum, t) => sum + toNumber(t?.pnl, 0), 0);
        const hasFocusOrDeltaZeroDrop = Boolean(
          nt.length > 0 &&
          !isAuthoritativeEmptyHeartbeat &&
          (
            (computedNtActivePnl !== 0 && incomingActiveTick !== undefined && toNumber(incomingActiveTick, 0) === 0) ||
            (hasTargetedFocus && toNumber(incomingActiveTick, 0) === 0 && hasCachedActive && emptyOrUnpricedTrades)
          )
        );
        const guardZero = isResuming || isUnpricedResumeTick || hasFocusOrDeltaZeroDrop;
        const prevTotalPnl = toNumber(st.totalPnl, 0) !== 0 ? st.totalPnl : toNumber(st.lastKnownPnl?.totalPnl, 0);
        const prevRealizedPnl = toNumber(st.realizedPnl, 0) !== 0 ? st.realizedPnl : toNumber(st.lastKnownPnl?.realizedPnl, 0);
        const prevActivePnl = toNumber(st.activePnl, 0) !== 0 ? st.activePnl : toNumber(st.lastKnownPnl?.activePnl, 0);
        const effectiveIncomingTickActive = ((isUnpricedResumeTick || hasFocusOrDeltaZeroDrop) && computedNtActivePnl !== 0)
          ? computedNtActivePnl
          : (incomingActiveTick !== undefined ? incomingActiveTick : (nt.length > 0 ? computedNtActivePnl : undefined));

        const nextActivePnl = isAuthoritativeEmptyHeartbeat
          ? 0
          : resolveNonZeroMetric(
              effectiveIncomingTickActive,
              prevActivePnl,
              guardZero
            );
        const rawRealizedTick = d.realized_pnl ?? d.realizedPnl;
        const tradeCountUnchangedOnTick = nt.length === currentActiveTrades.length;
        const transientRealizedZero = Boolean(
          st.sessionActive &&
          tradeCountUnchangedOnTick &&
          prevRealizedPnl !== 0 &&
          rawRealizedTick !== undefined &&
          rawRealizedTick !== null &&
          toNumber(rawRealizedTick, 0) === 0 &&
          (d.stats?.entryCount === undefined || toNumber(d.stats.entryCount, 0) <= toNumber(st.entryCount, 0))
        );
        const nextRealizedPnl = resolveNonZeroMetric(
          rawRealizedTick !== undefined && rawRealizedTick !== null
            ? rawRealizedTick
            : (nextPnl !== undefined ? toNumber(nextPnl, 0) - toNumber(nextActivePnl, 0) : undefined),
          prevRealizedPnl,
          guardZero || transientRealizedZero
        );
        const tickActiveDroppedWithCache = Boolean(
          (guardZero || transientRealizedZero) &&
          (
            (prevActivePnl !== 0 && toNumber(incomingActiveTick, 0) === 0 && toNumber(nextActivePnl, 0) !== 0) ||
            transientRealizedZero
          )
        );
        const nextTotalPnl = resolveNonZeroMetric(
          tickActiveDroppedWithCache && nextPnl !== undefined
            ? toNumber(nextRealizedPnl, 0) + toNumber(nextActivePnl, 0)
            : nextPnl,
          prevTotalPnl,
          guardZero || transientRealizedZero
        );
        const nextVariantStats = resolveVariantStats(d.variant_stats, st.variantStats, guardZero || transientRealizedZero, {
          activeTrades: nt,
          baseLabel: nextConfig?.strategy_label || st.config?.strategy_label,
          cachedTrades: cachedTradesMap,
        });
        const nextTotalRiskPct = isAuthoritativeEmptyHeartbeat ? 0 : resolveNonZeroMetric(d.total_risk_pct, st.totalRiskPct, guardZero);
        const nextTotalSlUsed = isAuthoritativeEmptyHeartbeat ? 0 : resolveNonZeroMetric(d.total_sl_used, st.totalSlUsed, guardZero);
        const nextTotalEstPnlToRealize = isAuthoritativeEmptyHeartbeat ? 0 : resolveNonZeroMetric(d.total_est_pnl_to_realize, st.totalEstPnlToRealize, guardZero);
        const nextEntryCount = d.stats?.entryCount !== undefined
          ? Math.max(toNumber(d.stats.entryCount, 0), toNumber(st.entryCount, 0))
          : st.entryCount;
        const nextHitCount = d.stats?.hitCount !== undefined
          ? Math.max(toNumber(d.stats.hitCount, 0), toNumber(st.hitCount, 0))
          : st.hitCount;

        const nextLastKnownPnl = reconcileLastKnownPnl({
          prevCache: st.lastKnownPnl,
          sessionId: st.strategyId,
          sessionActive: st.sessionActive,
          stopped: false,
          activeTrades: nt,
          variantStats: nextVariantStats,
          totalPnl: nextTotalPnl,
          realizedPnl: nextRealizedPnl,
          activePnl: nextActivePnl,
          entryCount: nextEntryCount,
          hitCount: nextHitCount,
          totalRiskPct: nextTotalRiskPct,
          totalSlUsed: nextTotalSlUsed,
          totalEstPnlToRealize: nextTotalEstPnlToRealize,
          holdZero: guardZero,
          isAuthoritativeTradeList: isAuthoritativeEmptyHeartbeat || (Boolean(d._heartbeat) && !hasTargetedFocus),
          baseLabel: nextConfig?.strategy_label || st.config?.strategy_label,
        });

        const isControlOnlyTick =
          !Array.isArray(d.trades) &&
          d.balance === undefined &&
          nextPnl === undefined &&
          incomingActiveTick === undefined &&
          d.variant_stats === undefined;

        return {
          lastAuthoritativeUpdateTs: nowTs,
          balance: resolveSafeBalance(d.balance, st.balance, false),
          realizedPnl: nextRealizedPnl,
          activePnl: nextActivePnl,
          totalPnl: nextTotalPnl,
          lastKnownPnl: nextLastKnownPnl,
          totalRiskPct: nextTotalRiskPct,
          totalSlUsed: nextTotalSlUsed,
          totalEstPnlToRealize: nextTotalEstPnlToRealize,
          entryCount: nextEntryCount, hitCount: nextHitCount, activeTrades: nt, variantStats: nextVariantStats, activeWindows: d.activeWindows || st.activeWindows, gateState: d.gateState ?? st.gateState, nextSlotTs: d.nextSlotTs ?? st.nextSlotTs, hibernating: d.hibernating ?? st.hibernating, hibernationMode: d.hibernation_mode ?? st.hibernationMode, isAdaptiveTightened: d.isAdaptiveTightened ?? st.isAdaptiveTightened, agreementRequired: d.agreementRequired ?? st.agreementRequired, tradfiAgreementRequired: d.tradfiAgreementRequired ?? st.tradfiAgreementRequired, gateReason: d.reason || st.gateReason, sessionPaused: d.paused ?? st.sessionPaused, pausedStrategies: d.paused_strategies ?? st.pausedStrategies ?? [], strategyGateStates: d.strategy_gate_states ?? st.strategyGateStates ?? {}, scannerPaused: d.scannerPaused ?? st.scannerPaused, lastScanTs: d.last_scan_ts ?? st.lastScanTs, nextScanTs: d.next_scan_ts ?? st.nextScanTs, scanIntervalMs: d.scan_interval_ms ?? st.scanIntervalMs, rateLimit: d.rateLimit || st.rateLimit, rateLimitLastSync: d.rateLimit ? new Date().toISOString() : st.rateLimitLastSync, monitoring: d.monitoring || st.monitoring, isEcoMode: d.isEcoMode ?? st.isEcoMode, analytics: d.analytics || st.analytics,
          config: nextConfig,
          tradesInPeriod: d.tradesInPeriod ?? st.tradesInPeriod,
          maxTradesPeriod: d.maxTradesPeriod ?? st.maxTradesPeriod,
          tradesIn24h: d.tradesIn24h ?? st.tradesIn24h,
          maxTrades24h: d.maxTrades24h ?? st.maxTrades24h,
          effectivePeriodMs: d.effectivePeriodMs ?? st.effectivePeriodMs,
          jitterFactor: d.jitterFactor ?? st.jitterFactor,
          apiStatus: d.apiStatus || st.apiStatus,
          lastUdsBalanceReason: d.lastUdsBalanceReason ?? st.lastUdsBalanceReason,
          lastUdsBalanceTs: d.lastUdsBalanceTs ?? st.lastUdsBalanceTs,
          isSyncingOnResume: isControlOnlyTick
            ? st.isSyncingOnResume
            : (isUnpricedResumeTick || (st.isSyncingOnResume && !d._heartbeat && nt.length > 0 && emptyOrUnpricedTrades))
        };
      });
    };

    const applyScannerPayload = (d, nowTs) => {
      if (wsGen !== engineGeneration || getSelectedEngine() !== activeEngine) return;
      if (get().isThrottled || get().isEngineSwitching) return;
      if (nowTs - lsu < 200) return; lsu = nowTs;
      set(st => {
        const currentScannerResults = Array.isArray(st.scannerResults) ? st.scannerResults : [];
        // BOLT OPTIMIZATION: Use Map for O(1) lookup during normalization to achieve O(N+M) complexity.
        const prevMap = new Map(currentScannerResults.map(r => [r.symbol, r]));
        const rawBaseOpportunities = Array.isArray(d.opportunities)
          ? d.opportunities
          : (Array.isArray(d.variant_opportunities?.[0]?.opportunities)
              ? d.variant_opportunities[0].opportunities
              : []);
        return {
          lastAuthoritativeUpdateTs: nowTs,
          scannerResults: rawBaseOpportunities.map(o => {
            const sym = String(o.symbol || '').replace(/[^A-Z0-9]/gi, '').substring(0, 20);
            const p = prevMap.get(sym);
            const n = normalizeOpportunity(o, p);
            if (!n) return null;
            if (n === p) return p; // unchanged: reuse previous reference so React.memo bails out

            // BOLT: Aggressive data retention. Preserve telemetry and breakdowns across gated updates.
            return {
              ...n,
              history: (n.history && n.history.length > 0) ? n.history : p?.history,
              ohlc_history: (n.ohlc_history && n.ohlc_history.length > 0) ? n.ohlc_history : p?.ohlc_history,
              score_breakdown: n.score_breakdown || p?.score_breakdown,
              signalResult: n.signalResult || p?.signalResult
            };
          }).filter(Boolean),
          variantScannerResults: Array.isArray(d.variant_opportunities) && d.variant_opportunities.length > 0 ? d.variant_opportunities.reduce((acc, v) => {
            if (!v || !Array.isArray(v.opportunities)) return acc;
            const label = v.strategy_label || 'Momentum Strategy';
            const prevOppMap = new Map(((st.variantScannerResults && st.variantScannerResults[label]) || []).map(r => [r.symbol, r]));
            acc[label] = v.opportunities.map(o => {
              const sym = String(o.symbol || '').replace(/[^A-Z0-9]/gi, '').substring(0, 20);
              const p = prevOppMap.get(sym);
              const n = normalizeOpportunity(o, p);
              if (!n) return null;
              if (n === p) return p; // unchanged: reuse previous reference so React.memo bails out
              return {
                ...n,
                history: (n.history && n.history.length > 0) ? n.history : p?.history,
                ohlc_history: (n.ohlc_history && n.ohlc_history.length > 0) ? n.ohlc_history : p?.ohlc_history,
                score_breakdown: n.score_breakdown || p?.score_breakdown,
                signalResult: n.signalResult || p?.signalResult
              };
            }).filter(Boolean);
            return acc;
          }, { ...(st.variantScannerResults || {}) }) : st.variantScannerResults,
          activeWindows: d.activeWindows || st.activeWindows,
          hibernating: d.hibernating ?? st.hibernating,
          lastScanTs: d.last_scan_ts ?? st.lastScanTs,
          nextScanTs: d.next_scan_ts ?? st.nextScanTs,
          scanIntervalMs: d.scan_interval_ms ?? st.scanIntervalMs
        };
      });
    };

    const frameCoalescer = createFrameCoalescer({
      onTick: applyTickPayload,
      onScanner: applyScannerPayload,
    });
    activeFrameCoalescer = frameCoalescer;

    ws.onmessage = (e) => {
      if (get().ws !== ws || wsGen !== engineGeneration || getSelectedEngine() !== activeEngine) return;
      if (get().isThrottled) return;
      const nowTs = Date.now();
      let d;
      try {
        d = JSON.parse(e.data);
      } catch (_) {
        return;
      }

      // Drop stale pre-resume OS-buffered frames and out-of-order server payloads
      const gate = resumeBarrier.shouldAcceptFrame(d, nowTs);
      if (!gate.accept) return;

      if (d.type === 'status' || d.type === 'session') {
        frameCoalescer.clearPending();
        if (get().isSyncingOnResume) {
          console.log(`[Store] Received status/session update. Checking PnL readiness.`);
        }
        set((st) => {
          const stop = d.status === 'stopped' || d.running === false;
          const inFocusTransition = (nowTs - (st._lastFocusChangeTs || 0)) < 2500;
          const isResuming = st.isSyncingOnResume || inFocusTransition;
          const currentActiveTrades = Array.isArray(st.activeTrades) ? st.activeTrades : [];
          const currentTradeHistory = Array.isArray(st.tradeHistory) ? st.tradeHistory : [];
          const cachedTradesMap = st.lastKnownPnl?.trades || {};

          const hasStatusTradesArray = Array.isArray(d.activeTrades);
          const rawRealizedForEmptyCheck = d.realizedPnl ?? d.realized_pnl;
          const prevRealizedForEmptyCheck = toNumber(st.realizedPnl, 0) !== 0 ? toNumber(st.realizedPnl, 0) : toNumber(st.lastKnownPnl?.realizedPnl, 0);
          const hasEmptyResumeClosureEvidenceFlag = hasEmptyResumeClosureEvidence({
            incomingEntryCount: d.stats?.entryCount,
            prevEntryCount: st.entryCount,
            incomingRealizedPnl: rawRealizedForEmptyCheck,
            prevRealizedPnl: prevRealizedForEmptyCheck,
            incomingHistory: d.history,
            currentActiveTrades,
            incomingVariantStats: d.variant_stats,
            prevVariantStats: st.variantStats,
            cachedVariants: st.lastKnownPnl?.variants,
          });
          const isNewStatusSession = Boolean(!stop && d.strategyId && st.strategyId && d.strategyId !== st.strategyId);
          const isUnconfirmedEmptyResumeStatus = Boolean(
            !stop &&
            !isNewStatusSession &&
            isResuming &&
            hasStatusTradesArray &&
            d.activeTrades.length === 0 &&
            currentActiveTrades.length > 0 &&
            (d._resumeSeq === undefined || !hasEmptyResumeClosureEvidenceFlag)
          );

          let nt = currentActiveTrades;
          if (stop) nt = [];
          else if (hasStatusTradesArray) {
            if (d.activeTrades.length > 0) {
              const m = new Map(currentActiveTrades.map(t => [t.id || t.symbol, t]));
              nt = d.activeTrades
                .map(t => normalizeTrade(t, m.get(t.id || t.symbol), isResuming))
                .filter(Boolean)
                .map(t => mergeTradeWithCachedPnl(t, cachedTradesMap, isResuming));
            } else if (isUnconfirmedEmptyResumeStatus) {
              // Hold existing trades on unconfirmed empty status frames (including _resumeSeq echoes without closure evidence)
              nt = currentActiveTrades;
            } else {
              // Confirmed WS 'status' / 'session' empty snapshot
              nt = [];
            }
          }

          // BOLT: Smart history merging to prevent flickering or data loss.
          // We only update history if the backend provides a non-empty list.
          // This allows session-specific updates without wiping global history.
          let nextHistory = currentTradeHistory;
          if (d.history && Array.isArray(d.history) && d.history.length > 0) {
            const m = new Map(currentTradeHistory.map(t => [t.id, t]));
            for (let i = 0; i < d.history.length; i++) {
              const raw = d.history[i];
              const prev = raw?.id ? m.get(raw.id) : null;
              const n = normalizeTrade(raw, prev, isResuming);
              if (n && n.status !== 'OPEN' && n.status !== 'ENTRY_FAILED') {
                m.set(n.id, n);
              }
            }
            nextHistory = Array.from(m.values()).sort((a, b) => (b.exit_ts_ms || 0) - (a.exit_ts_ms || 0));
          }

          let nextSessionHistory = Array.isArray(st.sessionTradeHistory) ? st.sessionTradeHistory : [];
          const resolvedSid = d.strategyId || st.strategyId;
          if (resolvedSid && d.history && Array.isArray(d.history) && d.history.length > 0) {
            const sm = new Map((st.sessionTradeHistoryId === resolvedSid ? nextSessionHistory : []).map(t => [t.id, t]));
            for (let i = 0; i < d.history.length; i++) {
              const raw = d.history[i];
              const prev = raw?.id ? sm.get(raw.id) : null;
              const n = normalizeTrade(raw, prev, isResuming);
              if (n && n.status !== 'OPEN' && n.status !== 'ENTRY_FAILED' && (n.sessionId || n.session_id) === resolvedSid) {
                sm.set(n.id, n);
              }
            }
            nextSessionHistory = Array.from(sm.values()).sort((a, b) => (b.exit_ts_ms || 0) - (a.exit_ts_ms || 0));
          }

          let nextLogs = st.logs || [];
          if (Array.isArray(d.logLines) && d.logLines.length > 0) {
            const incoming = d.logLines.map(normalizeLog).filter(Boolean);
            const existingMap = new Map();
            const existingDedupKeys = new Set();
            (st.logs || []).forEach(l => {
              if (l.id) existingMap.set(l.id, l);
              if (l.dedupKey) existingDedupKeys.add(l.dedupKey);
              existingDedupKeys.add(`${l.ts}::${l.msg}`);
            });

            const merged = [...(st.logs || [])];
            incoming.forEach(l => {
              if (l.id && existingMap.has(l.id)) return;
              const dKey = l.dedupKey || `${l.ts}::${l.msg}`;
              if (existingDedupKeys.has(dKey)) return;

              // Fuzzy match against existing logs (within 3000ms)
              const isDuplicate = merged.some(ex =>
                ex.msg === l.msg &&
                Math.abs((ex.ts_ms || 0) - (l.ts_ms || 0)) < 3000
              );

              if (!isDuplicate) {
                existingDedupKeys.add(dKey);
                if (l.id) existingMap.set(l.id, l);
                merged.push(l);
              }
            });
            const currentLimit = Math.max(MAX_LOG_LINES, st.logLimit || MAX_LOG_LINES);
            nextLogs = merged
              .sort((a, b) => (b.ts_ms || 0) - (a.ts_ms || 0))
              .slice(0, currentLimit);
          }

          // BOLT: Prevent flickering during config sync
          const nextConfig = d.config ? (st.configSyncing ? st.config : deepMerge(st.config, d.config)) : st.config;

          const nextActiveSession = d.running ?? d.status === 'started';
          const nextPnl = d.totalPnl ?? d.total_pnl;

          const sessionChanged = (st.sessionActive !== nextActiveSession) || (d.strategyId && d.strategyId !== st.strategyId);
          const tradeClosed = currentActiveTrades.length > nt.length;
          if (sessionChanged || tradeClosed) {
            triggerDetailRefresh(get, sessionChanged, false);
          }

          const hasUnpricedCachedStatusTrade = !stop && Array.isArray(d.activeTrades) && d.activeTrades.length > 0 &&
            d.activeTrades.some((t) => {
              const idKey = t.id ? String(t.id) : null;
              const symKey = t.symbol ? String(t.symbol) : null;
              const cached = (idKey && cachedTradesMap[idKey]) || (symKey && cachedTradesMap[symKey]);
              const existing = currentActiveTrades.find((x) => (x.id && x.id === t.id) || (x.symbol && x.symbol === t.symbol));
              if (!isTradeUnpricedZero(t, existing || cached)) return false;
              return (cached && toNumber(cached.pnl, 0) !== 0) || (existing && toNumber(existing.pnl, 0) !== 0);
            });
          const rawIncomingUnpriced = !stop && Array.isArray(d.activeTrades) && d.activeTrades.length > 0 && (
            hasUnpricedCachedStatusTrade ||
            (
              d.activeTrades.every((t) => {
                const idKey = t.id ? String(t.id) : null;
                const symKey = t.symbol ? String(t.symbol) : null;
                const cached = (idKey && cachedTradesMap[idKey]) || (symKey && cachedTradesMap[symKey]);
                const existing = currentActiveTrades.find((x) => (x.id && x.id === t.id) || (x.symbol && x.symbol === t.symbol));
                return isTradeUnpricedZero(t, existing || cached);
              }) &&
              (
                st.isEngineSwitching ||
                !st.initialStatusLoaded ||
                toNumber(st.lastKnownPnl?.activePnl, 0) !== 0 ||
                toNumber(st.activePnl, 0) !== 0 ||
                currentActiveTrades.some(t => toNumber(t.pnl) !== 0)
              )
            )
          );
          const isEngineSwitchStatus = Boolean(st.isEngineSwitching && !rawIncomingUnpriced);
          const isStatusEmptyTrades = !stop && hasStatusTradesArray && d.activeTrades.length === 0 && !isUnconfirmedEmptyResumeStatus;
          const guardZero = !stop && !isEngineSwitchStatus && !isNewStatusSession && (rawIncomingUnpriced || isUnconfirmedEmptyResumeStatus || (isResuming && !isStatusEmptyTrades));
          const prevTotalPnl = (isEngineSwitchStatus || isNewStatusSession) ? 0 : (toNumber(st.totalPnl, 0) !== 0 ? st.totalPnl : toNumber(st.lastKnownPnl?.totalPnl, 0));
          const prevRealizedPnl = (isEngineSwitchStatus || isNewStatusSession) ? 0 : (toNumber(st.realizedPnl, 0) !== 0 ? st.realizedPnl : toNumber(st.lastKnownPnl?.realizedPnl, 0));
          const prevActivePnl = (isEngineSwitchStatus || isNewStatusSession) ? 0 : (toNumber(st.activePnl, 0) !== 0 ? st.activePnl : toNumber(st.lastKnownPnl?.activePnl, 0));

          const computedNtActivePnl = nt.reduce((sum, t) => sum + toNumber(t?.pnl, 0), 0);
          const incomingActiveStatus = d.activePnl ?? d.active_pnl;
          const effectiveIncomingStatusActive = (rawIncomingUnpriced && computedNtActivePnl !== 0)
            ? computedNtActivePnl
            : (incomingActiveStatus !== undefined ? incomingActiveStatus : (nt.length > 0 ? computedNtActivePnl : undefined));
          const nextActivePnl = stop || isStatusEmptyTrades
            ? 0
            : resolveNonZeroMetric(
                effectiveIncomingStatusActive,
                prevActivePnl,
                guardZero
              );
          const rawRealizedStatus = d.realizedPnl ?? d.realized_pnl;
          const nextRealizedPnl = resolveNonZeroMetric(
            rawRealizedStatus !== undefined && rawRealizedStatus !== null
              ? rawRealizedStatus
              : (nextPnl !== undefined ? toNumber(nextPnl, 0) - toNumber(nextActivePnl, 0) : undefined),
            prevRealizedPnl,
            guardZero
          );
          const statusActiveDroppedWithCache = Boolean(
            guardZero &&
            prevActivePnl !== 0 &&
            toNumber(incomingActiveStatus, 0) === 0 &&
            toNumber(nextActivePnl, 0) !== 0
          );
          const nextTotalPnl = resolveNonZeroMetric(
            statusActiveDroppedWithCache && nextPnl !== undefined
              ? toNumber(nextRealizedPnl, 0) + toNumber(nextActivePnl, 0)
              : nextPnl,
            prevTotalPnl,
            guardZero
          );
          const nextVariantStats = stop
            ? {}
            : (isEngineSwitchStatus && d.variant_stats && typeof d.variant_stats === 'object'
                ? d.variant_stats
                : resolveVariantStats(d.variant_stats, (isEngineSwitchStatus || isNewStatusSession) ? {} : st.variantStats, guardZero, {
                    activeTrades: nt,
                    baseLabel: nextConfig?.strategy_label || st.config?.strategy_label,
                    cachedTrades: cachedTradesMap,
                  }));
          const nextTotalRiskPct = stop || isStatusEmptyTrades ? 0 : resolveNonZeroMetric(d.totalRiskPct, (isEngineSwitchStatus || isNewStatusSession) ? 0 : st.totalRiskPct, guardZero);
          const nextTotalSlUsed = stop || isStatusEmptyTrades ? 0 : resolveNonZeroMetric(d.totalSlUsed, (isEngineSwitchStatus || isNewStatusSession) ? 0 : st.totalSlUsed, guardZero);
          const nextTotalEstPnlToRealize = stop || isStatusEmptyTrades ? 0 : resolveNonZeroMetric(d.totalEstPnlToRealize ?? d.total_est_pnl_to_realize, (isEngineSwitchStatus || isNewStatusSession) ? 0 : st.totalEstPnlToRealize, guardZero);
          const resetStatusCounters = stop || isEngineSwitchStatus || isNewStatusSession;
          const nextEntryCount = d.stats?.entryCount !== undefined
            ? (resetStatusCounters ? toNumber(d.stats.entryCount, 0) : Math.max(toNumber(d.stats.entryCount, 0), toNumber(st.entryCount, 0)))
            : (resetStatusCounters ? 0 : st.entryCount);
          const nextHitCount = d.stats?.hitCount !== undefined
            ? (resetStatusCounters ? toNumber(d.stats.hitCount, 0) : Math.max(toNumber(d.stats.hitCount, 0), toNumber(st.hitCount, 0)))
            : (resetStatusCounters ? 0 : st.hitCount);

          const nextLastKnownPnl = reconcileLastKnownPnl({
            prevCache: (isEngineSwitchStatus || isNewStatusSession) ? createEmptyLastKnownPnl(resolvedSid) : st.lastKnownPnl,
            sessionId: resolvedSid,
            sessionActive: nextActiveSession,
            stopped: stop,
            activeTrades: nt,
            variantStats: nextVariantStats,
            totalPnl: nextTotalPnl,
            realizedPnl: nextRealizedPnl,
            activePnl: nextActivePnl,
            entryCount: nextEntryCount,
            hitCount: nextHitCount,
            totalRiskPct: nextTotalRiskPct,
            totalSlUsed: nextTotalSlUsed,
            totalEstPnlToRealize: nextTotalEstPnlToRealize,
            holdZero: guardZero,
            isAuthoritativeTradeList: stop || (hasStatusTradesArray && !isUnconfirmedEmptyResumeStatus),
            baseLabel: nextConfig?.strategy_label || st.config?.strategy_label,
          });

          const stillAwaitingResumePrice = rawIncomingUnpriced || isUnconfirmedEmptyResumeStatus;
          return {
            lastAuthoritativeUpdateTs: isUnconfirmedEmptyResumeStatus ? st.lastAuthoritativeUpdateTs : nowTs,
            _lastFocusChangeTs: stillAwaitingResumePrice && inFocusTransition ? st._lastFocusChangeTs : 0,
            sessionActive: nextActiveSession,
            sessionPaused: d.paused ?? st.sessionPaused,
            pausedStrategies: d.paused_strategies ?? st.pausedStrategies ?? [],
            strategyGateStates: d.strategy_gate_states ?? st.strategyGateStates ?? {},
            strategyId: d.strategyId || st.strategyId,
            balance: resolveSafeBalance(d.balance, isEngineSwitchStatus ? 0 : st.balance, isEngineSwitchStatus),
            realizedPnl: nextRealizedPnl,
            activePnl: nextActivePnl,
            totalPnl: nextTotalPnl,
            lastKnownPnl: nextLastKnownPnl,
            totalRiskPct: nextTotalRiskPct,
            totalSlUsed: nextTotalSlUsed,
            totalEstPnlToRealize: nextTotalEstPnlToRealize,
            entryCount: nextEntryCount,
            hitCount: nextHitCount,
            activeTrades: nt,
            variantStats: nextVariantStats,
            logs: nextLogs,
            scannerResults: Array.isArray(d.scannerResults) ? (() => {
              const prevOppMap = new Map((st.scannerResults || []).map(r => [r.symbol, r]));
              return d.scannerResults.map(o => {
                const sym = String(o?.symbol || '').replace(/[^A-Z0-9]/gi, '').substring(0, 20);
                return normalizeOpportunity(o, prevOppMap.get(sym));
              }).filter(Boolean);
            })() : (st.scannerResults || []),
            variantScannerResults: Array.isArray(d.variant_opportunities) && d.variant_opportunities.length > 0 ? d.variant_opportunities.reduce((acc, v) => {
              if (!v || !Array.isArray(v.opportunities)) return acc;
              const label = v.strategy_label || 'Momentum Strategy';
              const prevOppMap = new Map(((st.variantScannerResults && st.variantScannerResults[label]) || []).map(r => [r.symbol, r]));
              acc[label] = v.opportunities.map(o => {
                const sym = String(o.symbol || '').replace(/[^A-Z0-9]/gi, '').substring(0, 20);
                const p = prevOppMap.get(sym);
                return normalizeOpportunity(o, p);
              }).filter(Boolean);
              return acc;
            }, { ...(st.variantScannerResults || {}) }) : (st.variantScannerResults || {}),
            activeWindows: Array.isArray(d.activeWindows) ? d.activeWindows.map(w => ({...w})) : (Array.isArray(st.activeWindows) ? st.activeWindows : []),
            tradeHistory: nextHistory,
            sessionTradeHistory: stop ? [] : nextSessionHistory,
            sessionTradeHistoryId: stop ? null : (resolvedSid || st.sessionTradeHistoryId),
            gateState: d.gateState ?? st.gateState,
            nextSlotTs: d.nextSlotTs ?? st.nextSlotTs,
            hibernating: d.hibernating ?? st.hibernating,
            hibernationMode: d.hibernation_mode ?? st.hibernationMode,
            isAdaptiveTightened: d.isAdaptiveTightened ?? st.isAdaptiveTightened,
            agreementRequired: d.agreementRequired ?? st.agreementRequired,
            tradfiAgreementRequired: d.tradfiAgreementRequired ?? st.tradfiAgreementRequired,
            scannerPaused: d.scannerPaused ?? st.scannerPaused,
            lastScanTs: d.last_scan_ts ?? st.lastScanTs,
            nextScanTs: d.next_scan_ts ?? st.nextScanTs,
            scanIntervalMs: d.scan_interval_ms ?? st.scanIntervalMs,
            config: nextConfig,
            lastUdsBalanceReason: d.lastUdsBalanceReason ?? extractUdsBalanceFromLogs(nextLogs, st.lastUdsBalanceReason, st.lastUdsBalanceTs).reason,
            lastUdsBalanceTs: d.lastUdsBalanceTs ?? extractUdsBalanceFromLogs(nextLogs, st.lastUdsBalanceReason, st.lastUdsBalanceTs).ts,
            tradesInPeriod: d.tradesInPeriod ?? st.tradesInPeriod,
            maxTradesPeriod: d.maxTradesPeriod ?? st.maxTradesPeriod,
            tradesIn24h: d.tradesIn24h ?? st.tradesIn24h,
            maxTrades24h: d.maxTrades24h ?? st.maxTrades24h,
            effectivePeriodMs: d.effectivePeriodMs ?? st.effectivePeriodMs,
            jitterFactor: d.jitterFactor ?? st.jitterFactor,
            apiStatus: d.apiStatus || st.apiStatus,
            initialStatusLoaded: true,
            isSyncing: false,
            isEngineSwitching: false,
            isSyncingOnResume: stillAwaitingResumePrice
          };
        });
      } else if (d.type === 'tick') {
        frameCoalescer.enqueueTick(d, nowTs);
      } else if (d.type === 'monitoring_update') {
        if (d.monitoring && getClientStreamProfile(get().viewMode).monitoringEnabled) {
          set({ monitoring: d.monitoring });
        }
      } else if (d.type === 'balance_update') {
        set(st => ({
          lastAuthoritativeUpdateTs: nowTs,
          balance: resolveSafeBalance(d.balance, st.balance, d.reason === 'LIQUIDATION' || d.explicitZero === true),
          lastUdsBalanceReason: d.reason ?? st.lastUdsBalanceReason,
          lastUdsBalanceTs: d.ts ?? nowTs,
        }));
      } else if (d.type === 'log') {
        if (!getClientStreamProfile(get().viewMode).logsEnabled) return;
        const n = normalizeLog(d);
        if (n) {
          logBuffer.push(n);
          // Only set timeout if there isn't one pending for this buffer
          if (!logBufferTimeout) {
            logBufferTimeout = setTimeout(() => {
              logBufferTimeout = null;
              if (logBuffer.length === 0) return;

              set(st => {
                const logs = st.logs || [];
                const udsBal = extractUdsBalanceFromLogs(logBuffer, st.lastUdsBalanceReason, st.lastUdsBalanceTs);
                const udsReason = udsBal.reason;
                const udsTs = udsBal.ts;

                const incoming = [];
                for (const log of logBuffer) {

                  // Deduplicate against existing logs and other incoming logs
                  const exactKey = log.id || `${log.ts}-${log.msg}`;
                  const dedupKey = log.dedupKey || `${log.ts}::${log.msg}`;

                  const isExactDuplicate = logs.some(ex =>
                    (ex.id && ex.id === log.id) ||
                    (ex.dedupKey && ex.dedupKey === dedupKey) ||
                    `${ex.ts}::${ex.msg}` === dedupKey
                  ) || incoming.some(ex =>
                    (ex.id && ex.id === log.id) ||
                    (ex.dedupKey && ex.dedupKey === dedupKey) ||
                    `${ex.ts}::${ex.msg}` === dedupKey
                  );

                  if (isExactDuplicate) continue;

                  const logTsMs = log.ts_ms || Date.now();
                  let isFuzzyDuplicate = false;

                  // Check against existing logs (within 3000ms)
                  for (let i = 0; i < Math.min(logs.length, 50); i++) {
                    const ex = logs[i];
                    if (ex.msg === log.msg) {
                      const exTsMs = ex.ts_ms || Date.now();
                      if (Math.abs(exTsMs - logTsMs) < 3000) {
                        isFuzzyDuplicate = true;
                        break;
                      }
                    }
                  }

                  // Check against new incoming buffer
                  if (!isFuzzyDuplicate) {
                    for (let i = 0; i < incoming.length; i++) {
                      const ex = incoming[i];
                      if (ex.msg === log.msg) {
                        const exTsMs = ex.ts_ms || Date.now();
                        if (Math.abs(exTsMs - logTsMs) < 3000) {
                          isFuzzyDuplicate = true;
                          break;
                        }
                      }
                    }
                  }

                  if (!isFuzzyDuplicate) {
                    incoming.unshift(log); // Unshift so newer logs are at the front
                  }
                }
                logBuffer = [];
                const currentLimit = Math.max(MAX_LOG_LINES, st.logLimit || MAX_LOG_LINES);
                return { lastAuthoritativeUpdateTs: Date.now(), lastUdsBalanceReason: udsReason, lastUdsBalanceTs: udsTs, logs: [...incoming, ...logs].slice(0, currentLimit) };
              });
            }, 250);
          }
        }
      } else if (d.type === 'scanner') {
        const st = get();
        const hasFocusedScanner = Boolean(
          st._subscriptions &&
          (st._subscriptions.strategies?.size > 0 || st._subscriptions.scannerSymbols?.size > 0)
        );
        if (!getClientStreamProfile(st.viewMode).scannerEnabled && !hasFocusedScanner) return;
        frameCoalescer.enqueueScanner(d, nowTs);
      } else if (d.type === 'trade_event') {
        frameCoalescer.clearPending();
        set(st => {
          const cachedTradesMap = st.lastKnownPnl?.trades || {};
          const prevMatchingTrade = d.trade
            ? (st.activeTrades || []).find(x => (d.trade.id && x.id === d.trade.id) || (d.trade.symbol && x.symbol === d.trade.symbol)) || null
            : null;
          const holdTradeEventMetrics = d.event !== 'closed' && Boolean(prevMatchingTrade);
          const rawNormalized = d.trade ? normalizeTrade(d.trade, prevMatchingTrade, holdTradeEventMetrics) : null;
          const t = rawNormalized && d.event !== 'closed'
            ? mergeTradeWithCachedPnl(rawNormalized, cachedTradesMap, holdTradeEventMetrics)
            : rawNormalized;

          let nextActive = st.activeTrades;
          if (d.event === 'closed') {
            nextActive = st.activeTrades.filter(x => x.symbol !== d.symbol && x.id !== d.id);
          } else if (t) {
            // BOLT: Prevent "Multiples" Ghost Trades. Ensure only one trade per symbol exists in the store.
            // This hardening ensures that even if backend sends redundant 'opened' events during retries,
            // the UI only renders the most recent authoritative trade.
            nextActive = [...st.activeTrades.filter(x => x.symbol !== t.symbol), t];
          }

          const nextEntryCount = d.stats?.entryCount !== undefined
            ? Math.max(toNumber(d.stats.entryCount, 0), toNumber(st.entryCount, 0))
            : st.entryCount;
          const nextHitCount = d.stats?.hitCount !== undefined
            ? Math.max(toNumber(d.stats.hitCount, 0), toNumber(st.hitCount, 0))
            : st.hitCount;

          const tradeHistory = st.tradeHistory || [];
          let updatedHistory = tradeHistory;
          if (d.event === 'closed') {
            const rawClosed = t || (d.trade ? normalizeTrade(d.trade, prevMatchingTrade, false) : null) || {
              symbol: d.symbol,
              pnl: d.pnl ?? 0,
              exit_reason: d.reason || 'Closed',
              exit_ts: Date.now()
            };
            const currentSessionId = st.strategyId || (st.sessionList && st.sessionList[0]?.id) || 'default-session';
            const closedTradeObj = {
              ...rawClosed,
              status: rawClosed.status && rawClosed.status !== 'OPEN' ? rawClosed.status : 'CLOSED',
              exit_reason: d.reason || rawClosed.exit_reason || 'Closed',
              exit_ts: rawClosed.exit_ts || Date.now(),
              exit_ts_ms: rawClosed.exit_ts_ms || (rawClosed.exit_ts ? new Date(rawClosed.exit_ts).getTime() : Date.now()),
              sessionId: rawClosed.sessionId || rawClosed.session_id || currentSessionId,
              session_id: rawClosed.sessionId || rawClosed.session_id || currentSessionId,
              trading_mode: rawClosed.trading_mode || (rawClosed.paper_mode || rawClosed.paperMode ? 'paper' : (st.config?.trading_mode || 'live')),
              paper_mode: rawClosed.paper_mode ?? rawClosed.paperMode ?? (st.config?.paper_mode ?? true),
            };
            const alreadyInAll = closedTradeObj.id ? tradeHistory.some(x => x.id === closedTradeObj.id) : false;
            const bumpClosedCounts = (counts) => {
              if (!counts || typeof counts !== 'object' || alreadyInAll || closedTradeObj.is_reconciliation === true) return counts;
              const next = { ...counts, total: (Number(counts.total) || 0) + 1 };
              for (const k of ['7D', '14D', '4W', '30D', '6M', '1Y']) {
                if (next[k] !== undefined) next[k] = (Number(next[k]) || 0) + 1;
              }
              return next;
            };
            updatedHistory = [closedTradeObj, ...tradeHistory.filter(x => x.id !== closedTradeObj.id && (x.id || `${x.symbol}-${x.exit_ts}`) !== (closedTradeObj.id || `${closedTradeObj.symbol}-${closedTradeObj.exit_ts}`))].slice(0, 50000);
            const curSessionHist = Array.isArray(st.sessionTradeHistory) ? st.sessionTradeHistory : [];
            const updatedSessionHistory = st.strategyId && (closedTradeObj.sessionId === st.strategyId || closedTradeObj.session_id === st.strategyId)
              ? [closedTradeObj, ...curSessionHist.filter(x => x.id !== closedTradeObj.id && (x.id || `${x.symbol}-${x.exit_ts}`) !== (closedTradeObj.id || `${closedTradeObj.symbol}-${closedTradeObj.exit_ts}`))].slice(0, 50000)
              : curSessionHist;
            setTimeout(() => {
              if (typeof get().fetchAnalytics === 'function') get().fetchAnalytics();
              if (typeof get().fetchTradeHistory === 'function') {
                // Incremental head refresh (merges with retained older trades without re-downloading full DB)
                get().fetchTradeHistory('all', 25, { includeCounts: false });
              }
            }, 100);
            const nextActivePnl = nextActive.reduce((sum, x) => sum + toNumber(x?.pnl, 0), 0);
            const nextRealizedPnl = alreadyInAll
              ? toNumber(st.realizedPnl, 0)
              : toNumber(st.realizedPnl, 0) + toNumber(closedTradeObj.pnl, 0);
            const nextTotalPnl = nextRealizedPnl + nextActivePnl;
            const allClosed = nextActive.length === 0;
            const nextTotalRiskPct = allClosed ? 0 : st.totalRiskPct;
            const nextTotalSlUsed = allClosed ? 0 : st.totalSlUsed;
            const nextTotalEstPnlToRealize = allClosed ? nextRealizedPnl : st.totalEstPnlToRealize;
            const nextLastKnownPnl = reconcileLastKnownPnl({
              prevCache: st.lastKnownPnl,
              sessionId: st.strategyId,
              sessionActive: st.sessionActive,
              stopped: false,
              activeTrades: nextActive,
              variantStats: st.variantStats,
              totalPnl: nextTotalPnl,
              realizedPnl: nextRealizedPnl,
              activePnl: nextActivePnl,
              entryCount: nextEntryCount,
              hitCount: nextHitCount,
              totalRiskPct: nextTotalRiskPct,
              totalSlUsed: nextTotalSlUsed,
              totalEstPnlToRealize: nextTotalEstPnlToRealize,
              holdZero: false,
              isAuthoritativeTradeList: true,
            });
            return {
              lastAuthoritativeUpdateTs: nowTs,
              activeTrades: nextActive,
              activePnl: nextActivePnl,
              realizedPnl: nextRealizedPnl,
              totalPnl: nextTotalPnl,
              totalRiskPct: nextTotalRiskPct,
              totalSlUsed: nextTotalSlUsed,
              totalEstPnlToRealize: nextTotalEstPnlToRealize,
              lastKnownPnl: nextLastKnownPnl,
              tradeHistory: updatedHistory,
              sessionTradeHistory: updatedSessionHistory,
              tradeHistoryCounts: bumpClosedCounts(st.tradeHistoryCounts),
              sessionTradeHistoryCounts: st.strategyId && (closedTradeObj.sessionId === st.strategyId || closedTradeObj.session_id === st.strategyId)
                ? bumpClosedCounts(st.sessionTradeHistoryCounts)
                : st.sessionTradeHistoryCounts,
              entryCount: nextEntryCount,
              hitCount: nextHitCount
            };
          }
          const rawNextActivePnl = nextActive.reduce((sum, x) => sum + toNumber(x?.pnl, 0), 0);
          const unpricedEventActive = nextActive.length > 0 && nextActive.every((x) => isTradeUnpricedZero(x));
          const holdEventZero = st.isSyncingOnResume || unpricedEventActive || (holdTradeEventMetrics && rawNextActivePnl === 0);
          const nextActivePnl = resolveNonZeroMetric(
            rawNextActivePnl,
            toNumber(st.activePnl, 0) !== 0 ? st.activePnl : toNumber(st.lastKnownPnl?.activePnl, 0),
            holdEventZero
          );
          return {
            lastAuthoritativeUpdateTs: nowTs,
            activeTrades: nextActive,
            activePnl: nextActivePnl,
            lastKnownPnl: reconcileLastKnownPnl({
              prevCache: st.lastKnownPnl,
              sessionId: st.strategyId,
              sessionActive: st.sessionActive,
              stopped: false,
              activeTrades: nextActive,
              variantStats: st.variantStats,
              totalPnl: st.totalPnl,
              realizedPnl: st.realizedPnl,
              activePnl: nextActivePnl,
              entryCount: nextEntryCount,
              hitCount: nextHitCount,
              totalRiskPct: st.totalRiskPct,
              totalSlUsed: st.totalSlUsed,
              totalEstPnlToRealize: st.totalEstPnlToRealize,
              holdZero: holdEventZero,
              isAuthoritativeTradeList: true,
            }),
            tradeHistory: updatedHistory,
            entryCount: nextEntryCount,
            hitCount: nextHitCount
          };
        });
      } else if (d.type === 'gate') {
        const incomingGate = d.gateState;
        // Per-symbol transient rejections (e.g. sl_out_of_bounds, risk_rejected) must not overwrite global session gateState
        const isGlobalGatePayload = incomingGate === null || incomingGate === undefined || isGatingState(incomingGate);
        set(st => ({
          lastAuthoritativeUpdateTs: nowTs,
          ...(isGlobalGatePayload ? { gateState: incomingGate ?? null, gateReason: d.reason } : {}),
          nextSlotTs: d.nextSlotTs ?? st.nextSlotTs,
          hibernating: d.hibernating ?? st.hibernating,
          isAdaptiveTightened: d.isAdaptiveTightened ?? st.isAdaptiveTightened,
          strategyGateStates: d.strategy_gate_states ?? st.strategyGateStates,
          scannerPaused: d.scannerPaused ?? st.scannerPaused
        }));
      }
      else if (d.type === 'api_status') set({ apiStatus: d });
      else if (d.type === 'stop_verification' && activeEngine === 'live') {
        set({ stopVerification: d })
      }
      else if (d.type === 'alert') {
        get().addAlert(d);
      }
      else if (d.type === 'session_terminated') {
        frameCoalescer.clearPending();
        get().setSessionActive(false, null);
      }
    };
    ws.onclose = (e) => {
      frameCoalescer.clearPending();
      if (activeFrameCoalescer === frameCoalescer) activeFrameCoalescer = null;
      if (get().ws !== ws || wsGen !== engineGeneration || getSelectedEngine() !== activeEngine) {
        return;
      }
      const wasExpected = (e && e.code === 1000) || get().wsStatus === 'offline';
      if (wsReconnectTimeout) {
        clearTimeout(wsReconnectTimeout);
        wsReconnectTimeout = null;
      }

      if (wasExpected) {
        if (wsErrorDebounceTimeout) {
          clearTimeout(wsErrorDebounceTimeout);
          wsErrorDebounceTimeout = null;
        }
        set({
          ws: null,
          wsStatus: 'offline',
          wsError: null,
          reconnectAttempts: 0
        });
        return;
      }

      // When browser is offline, pause reconnect loop cleanly so we don't burn retries
      // or accumulate a stale red wsStatus='error' banner that flashes on reconnect.
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        if (wsErrorDebounceTimeout) {
          clearTimeout(wsErrorDebounceTimeout);
          wsErrorDebounceTimeout = null;
        }
        set({
          ws: null,
          wsStatus: 'reconnecting',
          wsError: null,
          reconnectAttempts: 0,
        });
        return;
      }

      const att = get().reconnectAttempts;
      const isInitialDrop = att === 0;

      // SRE: Grace period debounce. On transient OS sleep/wake drops, enter 'reconnecting'
      // instead of screaming 'error'. Only escalate to 'error' if disconnected > 3000ms.
      set({
        ws: null,
        wsStatus: att >= 3 ? 'error' : 'reconnecting'
      });

      if (att >= 3) {
        if (wsErrorDebounceTimeout) {
          clearTimeout(wsErrorDebounceTimeout);
          wsErrorDebounceTimeout = null;
        }
        set({
          wsError: {
            message: e?.reason || (e?.code === 1006 ? 'WebSocket connection was closed unexpectedly or rejected by the server.' : `WebSocket disconnected (code ${e?.code || 'unknown'}).`),
            code: e?.code,
            timestamp: Date.now()
          }
        });
      } else if (!wsErrorDebounceTimeout) {
        wsErrorDebounceTimeout = setTimeout(() => {
          wsErrorDebounceTimeout = null;
          if (wsGen !== engineGeneration || getSelectedEngine() !== activeEngine) return;
          const currentStatus = get().wsStatus;
          if (currentStatus !== 'live' && currentStatus !== 'offline') {
            set({
              wsStatus: 'error',
              wsError: {
                message: e?.reason || (e?.code === 1006 ? 'WebSocket connection was closed unexpectedly or rejected by the server. Real-time ticker stream is paused.' : `WebSocket disconnected (code ${e?.code || 'unknown'}).`),
                code: e?.code,
                timestamp: Date.now()
              }
            });
          }
        }, 3000);
      }

      if (get().sessionActive || !wasExpected) {
        // Fast reconnect for wakeups (250ms), then gentle exponential backoff capped at 15s
        const del = isInitialDrop ? 250 : Math.min(1000 * Math.pow(1.5, att), 15000);
        set({ reconnectAttempts: att + 1 });
        wsReconnectTimeout = setTimeout(() => {
          wsReconnectTimeout = null;
          if (wsGen !== engineGeneration || getSelectedEngine() !== activeEngine) return;
          if (!get().ws && get().wsStatus !== 'offline') {
            get().connectWS();
          }
        }, del);
      }
    };
    set({ ws });
  },
  disconnectWS: () => {
    if (wsErrorDebounceTimeout) {
      clearTimeout(wsErrorDebounceTimeout);
      wsErrorDebounceTimeout = null;
    }
    if (wsReconnectTimeout) {
      clearTimeout(wsReconnectTimeout);
      wsReconnectTimeout = null;
    }
    const currentWs = get().ws;
    if (currentWs) {
      currentWs.onopen = null;
      currentWs.onmessage = null;
      currentWs.onerror = null;
      currentWs.onclose = null;
      try { currentWs.close(1000, 'Normal Closure'); } catch (_) {}
      set({ ws: null, wsStatus: 'offline', wsError: null, reconnectAttempts: 0 });
    }
  },
}), {
  name: engineStorageKey('momentum_trading_store'),
  storage: createJSONStorage(() => debouncedLocalStorage),
  partialize: (state) => ({
    // Whitelist only essential data to keep storage size under control and avoid stale session control bits.
    // WISP OPTIMIZATION: Removed heavy static API response keys `tradeHistory`, `lifetimeAnalytics`, and `analytics` from persistence.
    // This completely eliminates high-frequency synchronous serialization and blocking disk writes to `localStorage` on every WebSocket
    // tick, log line, or ticker broadcast. They are fetched cleanly on demand upon page load and view mounting.
    sessionActive: state.sessionActive,
    strategyId: state.strategyId,
    balance: state.balance,
    totalPnl: state.totalPnl,
    realizedPnl: state.realizedPnl,
    activePnl: state.activePnl,
    lastKnownPnl: state.lastKnownPnl,
    activeTrades: state.activeTrades,
    totalRiskPct: state.totalRiskPct,
    totalSlUsed: state.totalSlUsed,
    totalEstPnlToRealize: state.totalEstPnlToRealize,
    entryCount: state.entryCount,
    hitCount: state.hitCount,
    config: state.config,
    variantStats: state.variantStats,
    lastScanTs: state.lastScanTs,
    lastAuthoritativeUpdateTs: state.lastAuthoritativeUpdateTs,
    theme: state.theme,
    appearance: state.appearance,
  }),
  version: 1,
  onRehydrateStorage: () => (state) => {
    // BOLT: Defensive reset of ephemeral flags on resume
    if (state) {
      state.isThrottled = false;
      // Start in resuming state if session was active to trigger anti-flicker
      state.isSyncingOnResume = !!state.sessionActive;
      state.wsStatus = 'offline';
      state.ws = null;

      // Sync persisted appearance settings & apply theme on load
      const hydratedAppearance = normalizeAppearance(
        state.appearance || loadAppearanceSettings()
      );
      state.appearance = saveAppearanceSettings(hydratedAppearance);
      applyTheme(state.theme || 'default', state.appearance);

      // Sync global persisted view mode (independent of Live/Paper engine store)
      const persistedViewMode = loadViewMode();
      state.viewMode = persistedViewMode;
      applyViewModeAttribute(persistedViewMode);

      // Force collections to arrays to avoid TypeError: B is undefined
      state.activeTrades = Array.isArray(state.activeTrades) ? state.activeTrades : [];
      state.config = state.config && typeof state.config === 'object' && !Array.isArray(state.config)
        ? state.config
        : { ...defaultConfig };
      state.scannerResults = Array.isArray(state.scannerResults) ? state.scannerResults : [];
      state.variantScannerResults = state.variantScannerResults && typeof state.variantScannerResults === 'object' ? state.variantScannerResults : {};
      state.tradeHistory = Array.isArray(state.tradeHistory) ? state.tradeHistory : [];
      state.sessionTradeHistory = Array.isArray(state.sessionTradeHistory) ? state.sessionTradeHistory : [];
      state.logs = Array.isArray(state.logs) ? state.logs : [];
      state.alerts = Array.isArray(state.alerts) ? state.alerts : [];

      // Sanitize & restore session-cached PnL immediately on cold boot / resume
      const rawCache = state.lastKnownPnl && typeof state.lastKnownPnl === 'object'
        ? state.lastKnownPnl
        : createEmptyLastKnownPnl(state.strategyId);
      state.lastKnownPnl = {
        ...createEmptyLastKnownPnl(state.strategyId),
        ...rawCache,
        variants: rawCache.variants && typeof rawCache.variants === 'object' ? rawCache.variants : {},
        trades: rawCache.trades && typeof rawCache.trades === 'object' ? rawCache.trades : {},
      };
      if (state.sessionActive && state.activeTrades.length > 0) {
        state.activeTrades = state.activeTrades.map(t => mergeTradeWithCachedPnl(t, state.lastKnownPnl.trades, true));
      }
      if (toNumber(state.totalPnl, 0) === 0 && toNumber(state.lastKnownPnl.totalPnl, 0) !== 0 && state.sessionActive) {
        state.totalPnl = toNumber(state.lastKnownPnl.totalPnl, 0);
      }
      if (toNumber(state.realizedPnl, 0) === 0 && toNumber(state.lastKnownPnl.realizedPnl, 0) !== 0 && state.sessionActive) {
        state.realizedPnl = toNumber(state.lastKnownPnl.realizedPnl, 0);
      }
      if (toNumber(state.activePnl, 0) === 0 && toNumber(state.lastKnownPnl.activePnl, 0) !== 0 && state.sessionActive) {
        state.activePnl = toNumber(state.lastKnownPnl.activePnl, 0);
      }
      if (toNumber(state.entryCount, 0) === 0 && toNumber(state.lastKnownPnl.entryCount, 0) > 0 && state.sessionActive) {
        state.entryCount = toNumber(state.lastKnownPnl.entryCount, 0);
      }
      if (toNumber(state.hitCount, 0) === 0 && toNumber(state.lastKnownPnl.hitCount, 0) > 0 && state.sessionActive) {
        state.hitCount = toNumber(state.lastKnownPnl.hitCount, 0);
      }
      if (toNumber(state.totalRiskPct, 0) === 0 && toNumber(state.lastKnownPnl.totalRiskPct, 0) > 0 && state.sessionActive) {
        state.totalRiskPct = toNumber(state.lastKnownPnl.totalRiskPct, 0);
      }
      if (toNumber(state.totalSlUsed, 0) === 0 && toNumber(state.lastKnownPnl.totalSlUsed, 0) > 0 && state.sessionActive) {
        state.totalSlUsed = toNumber(state.lastKnownPnl.totalSlUsed, 0);
      }
      if (toNumber(state.totalEstPnlToRealize, 0) === 0 && toNumber(state.lastKnownPnl.totalEstPnlToRealize, 0) !== 0 && state.sessionActive) {
        state.totalEstPnlToRealize = toNumber(state.lastKnownPnl.totalEstPnlToRealize, 0);
      }
      if (state.sessionActive && state.lastKnownPnl.variants && typeof state.lastKnownPnl.variants === 'object') {
        const nextVs = state.variantStats && typeof state.variantStats === 'object' ? { ...state.variantStats } : {};
        for (const [label, cachedV] of Object.entries(state.lastKnownPnl.variants)) {
          if (!cachedV || typeof cachedV !== 'object') continue;
          const existingV = nextVs[label];
          const existingAllZero = !existingV || (
            toNumber(existingV.activePnl, 0) === 0 &&
            toNumber(existingV.realizedPnl, 0) === 0 &&
            toNumber(existingV.totalPnl, 0) === 0
          );
          const cachedHasData = (
            toNumber(cachedV.activePnl, 0) !== 0 ||
            toNumber(cachedV.realizedPnl, 0) !== 0 ||
            toNumber(cachedV.totalPnl, 0) !== 0
          );
          if (existingAllZero && cachedHasData) {
            nextVs[label] = {
              ...(existingV || {}),
              activePnl: toNumber(cachedV.activePnl, 0),
              unrealizedPnl: toNumber(cachedV.activePnl, 0),
              realizedPnl: toNumber(cachedV.realizedPnl, 0),
              totalPnl: toNumber(cachedV.totalPnl, 0),
              activeEstPnl: toNumber(cachedV.activeEstPnl, 0),
              totalEstPnlToRealize: toNumber(cachedV.totalEstPnlToRealize, 0),
              totalRiskPct: toNumber(cachedV.totalRiskPct, 0),
              entryCount: toNumber(cachedV.entryCount, 0),
              hitCount: toNumber(cachedV.hitCount, 0),
            };
          }
        }
        state.variantStats = nextVs;
      }

      // BOLT: If last update was long ago, force a sync window even if not explicit
      const age = Date.now() - (state.lastAuthoritativeUpdateTs || 0);
      if (age > 15000 && state.sessionActive) {
         state.isSyncingOnResume = true;
      }

      // Proactively fetch trade history and analytics on rehydration/app startup in browser
      if (typeof window !== 'undefined') {
        triggerDetailRefresh(useTradingStore.getState, false, false);
      }
    }
  }
}))

registerPopstateEngineHandler((urlMode) => {
  useTradingStore.getState().switchEngine(urlMode, { pushHistory: false });
});
