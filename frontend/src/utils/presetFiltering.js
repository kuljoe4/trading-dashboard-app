/**
 * Pure preset classification, usage-group filtering, secondary facet filtering, and sorting helpers.
 * Partitions presets cleanly into:
 *  - active: loaded base strategy, active variants, or strategies currently running in an active session
 *  - recent: recently loaded/saved presets or presets run in prior sessions (excluding active ones)
 *  - added: newly created or imported presets within the recency window (excluding active/recently used ones)
 *  - other: remaining library presets not currently active, recently used, or recently added
 */

export const RECENTLY_ADDED_WINDOW_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

const TIMEFRAME_SORT_ORDER = [
  '1m', '3m', '5m', '15m', '30m',
  '1h', '2h', '4h', '6h', '8h', '12h',
  '1d', '3d', '1w', '1M',
];

export function extractPresetCreatedTs(preset, addedTsByName = null) {
  const name = preset?.name;
  let localTs = 0;
  if (name && addedTsByName) {
    const rawLocal = addedTsByName instanceof Map ? addedTsByName.get(name) : addedTsByName[name];
    const parsedLocal = Number(rawLocal);
    if (Number.isFinite(parsedLocal) && parsedLocal > 0) {
      localTs = parsedLocal;
    }
  }

  let serverTs = 0;
  const rawServer = preset?.created_at ?? preset?.createdAt ?? null;
  if (typeof rawServer === 'number' && Number.isFinite(rawServer) && rawServer > 0) {
    serverTs = rawServer;
  } else if (typeof rawServer === 'string' && rawServer.trim()) {
    const parsed = Date.parse(rawServer);
    if (Number.isFinite(parsed) && parsed > 0) {
      serverTs = parsed;
    }
  } else if (rawServer instanceof Date && Number.isFinite(rawServer.getTime())) {
    serverTs = rawServer.getTime();
  }

  return Math.max(localTs, serverTs);
}

export function hasPresetBacktestConfig(preset) {
  const bt = preset?.config?.backtest_config;
  return Boolean(bt && typeof bt === 'object' && !Array.isArray(bt) && Object.keys(bt).length > 0);
}

export function getPresetTimeframeOptions(presets) {
  const safeList = Array.isArray(presets) ? presets : [];
  const tfSet = new Set();
  for (const p of safeList) {
    const tf = typeof p?.config?.scan_interval === 'string' ? p.config.scan_interval.trim() : '';
    if (tf) tfSet.add(tf);
  }
  return Array.from(tfSet).sort((a, b) => {
    const ia = TIMEFRAME_SORT_ORDER.indexOf(a);
    const ib = TIMEFRAME_SORT_ORDER.indexOf(b);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a.localeCompare(b);
  });
}

export function countActiveSecondaryPresetFilters({
  modeFilter = 'all',
  scopeFilter = 'all',
  timeframeFilter = 'all',
  sideFilter = 'all',
  backtestFilter = 'all',
  sortBy = 'default',
} = {}) {
  let count = 0;
  if (modeFilter && modeFilter !== 'all') count += 1;
  if (scopeFilter && scopeFilter !== 'all') count += 1;
  if (timeframeFilter && timeframeFilter !== 'all') count += 1;
  if (sideFilter && sideFilter !== 'all') count += 1;
  if (backtestFilter && backtestFilter !== 'all') count += 1;
  if (sortBy && sortBy !== 'default') count += 1;
  return count;
}

export function formatRelativePresetAge(tsMs, nowMs = Date.now()) {
  const ts = Number(tsMs);
  if (!Number.isFinite(ts) || ts <= 0) return null;
  const diffMs = Math.max(0, nowMs - ts);
  const mins = Math.floor(diffMs / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days}d ago`;
  const months = Math.floor(days / 30);
  return `${months}mo ago`;
}

export function classifyPresetUsage(preset, context = {}) {
  const name = preset?.name;
  const {
    activeBasePresetName = null,
    variantOrderMap = new Map(),
    activeSessionNames = new Set(),
    recentlyUsedNames = [],
    lastUsedTsByName = new Map(),
    recentlyAddedNames = [],
    addedTsByName = new Map(),
    recentlyAddedWindowMs = RECENTLY_ADDED_WINDOW_MS,
    nowMs = Date.now(),
  } = context;

  const lastUsedTs = Number(lastUsedTsByName.get(name) || 0);
  const addedTs = extractPresetCreatedTs(preset, addedTsByName);
  const isInAddedList = Boolean(name && Array.isArray(recentlyAddedNames) && recentlyAddedNames.includes(name));
  const isWithinAddedWindow = addedTs > 0 && (nowMs - addedTs) <= recentlyAddedWindowMs;
  const isRecentlyAdded = isInAddedList || isWithinAddedWindow;

  if (name && activeBasePresetName && name === activeBasePresetName && !variantOrderMap.has(name)) {
    return { group: 'active', role: 'active_base', tier: 0, lastUsedTs, addedTs };
  }
  if (name && variantOrderMap.has(name)) {
    return { group: 'active', role: 'active_variant', tier: 1, lastUsedTs, addedTs };
  }
  if (name && activeSessionNames.has(name)) {
    return { group: 'active', role: 'active_session', tier: 2, lastUsedTs, addedTs };
  }
  if (name && (recentlyUsedNames.includes(name) || lastUsedTs > 0)) {
    return { group: 'recent', role: 'recent', tier: 3, lastUsedTs, addedTs };
  }
  if (isRecentlyAdded) {
    return { group: 'added', role: 'added', tier: 4, lastUsedTs: 0, addedTs };
  }
  return { group: 'other', role: 'other', tier: 5, lastUsedTs: 0, addedTs };
}

function formatModeLabel(mode) {
  if (mode === 'live') return 'Live';
  if (mode === 'testnet') return 'Testnet';
  if (mode === 'paper') return 'Paper';
  return null;
}

export function buildPresetRuntimeContext({
  sessionActive = false,
  sessionPaused = false,
  pausedStrategies = [],
  activeTrades = [],
  liveConfig = null,
  selectedEngine = null,
  sessionList = [],
  strategyId = null,
  activeBasePresetName = null,
  activeVariants = [],
  otherEngineSnapshot = null,
} = {}) {
  const isActive = Boolean(sessionActive);
  const liveMode = isActive
    ? (liveConfig?.trading_mode || (liveConfig?.paper_mode ? 'paper' : (selectedEngine || 'paper')))
    : null;

  const liveBaseLabel = isActive
    ? (String(liveConfig?.strategy_label || '').trim() || null)
    : null;

  const liveVariantLabels = new Set();
  if (isActive && Array.isArray(liveConfig?.strategy_variants)) {
    for (const v of liveConfig.strategy_variants) {
      const lbl = String(v?.strategy_label || '').trim();
      if (lbl && lbl !== liveBaseLabel) {
        liveVariantLabels.add(lbl);
      }
    }
  }

  const pausedSet = new Set();
  if (Array.isArray(pausedStrategies)) {
    for (const lbl of pausedStrategies) {
      const clean = String(lbl || '').trim();
      if (clean) pausedSet.add(clean);
    }
  }

  const openTradesByLabel = new Map();
  if (Array.isArray(activeTrades)) {
    for (const trade of activeTrades) {
      if (!trade) continue;
      const lbl = String(
        trade.strategy_label ||
        trade.strategyLabel ||
        trade.strategy ||
        liveBaseLabel ||
        ''
      ).trim();
      if (!lbl) continue;
      openTradesByLabel.set(lbl, (openTradesByLabel.get(lbl) || 0) + 1);
    }
  }

  // Track active strategies running in another session or counterpart dual-engine (e.g. Live while viewing Paper)
  const otherActiveSessionInfoByLabel = new Map();
  const upsertOtherSession = (lbl, info) => {
    if (!lbl) return;
    const prev = otherActiveSessionInfoByLabel.get(lbl);
    if (!prev) {
      otherActiveSessionInfoByLabel.set(lbl, info);
      return;
    }
    otherActiveSessionInfoByLabel.set(lbl, {
      mode: prev.mode === 'live' ? 'live' : (info.mode || prev.mode),
      role: prev.role === 'base' || info.role === 'base' ? 'base' : 'variant',
      paused: Boolean(prev.paused && info.paused),
      sessionPaused: Boolean(prev.sessionPaused && info.sessionPaused),
      openTradesCount: (prev.openTradesCount || 0) + (info.openTradesCount || 0),
    });
  };

  if (otherEngineSnapshot && otherEngineSnapshot.sessionActive && otherEngineSnapshot.config) {
    const otherCfg = otherEngineSnapshot.config;
    const otherMode = otherEngineSnapshot.mode || otherCfg.trading_mode || (otherCfg.paper_mode ? 'paper' : 'live');
    const otherBase = String(otherCfg.strategy_label || '').trim();
    const otherSessionPaused = Boolean(otherEngineSnapshot.sessionPaused);
    const otherPausedSet = new Set(
      (Array.isArray(otherEngineSnapshot.pausedStrategies) ? otherEngineSnapshot.pausedStrategies : [])
        .map((x) => String(x || '').trim())
        .filter(Boolean)
    );
    const otherTradesByLabel = new Map();
    if (Array.isArray(otherEngineSnapshot.activeTrades)) {
      for (const t of otherEngineSnapshot.activeTrades) {
        if (!t) continue;
        const tLbl = String(t.strategy_label || t.strategyLabel || t.strategy || otherBase || '').trim();
        if (tLbl) otherTradesByLabel.set(tLbl, (otherTradesByLabel.get(tLbl) || 0) + 1);
      }
    }
    if (otherBase) {
      upsertOtherSession(otherBase, {
        mode: otherMode,
        role: 'base',
        paused: otherPausedSet.has(otherBase),
        sessionPaused: otherSessionPaused,
        openTradesCount: otherTradesByLabel.get(otherBase) || 0,
      });
    }
    if (Array.isArray(otherCfg.strategy_variants)) {
      for (const v of otherCfg.strategy_variants) {
        const lbl = String(v?.strategy_label || '').trim();
        if (!lbl || lbl === otherBase) continue;
        upsertOtherSession(lbl, {
          mode: otherMode,
          role: 'variant',
          paused: otherPausedSet.has(lbl),
          sessionPaused: otherSessionPaused,
          openTradesCount: otherTradesByLabel.get(lbl) || 0,
        });
      }
    }
    for (const [tLbl, count] of otherTradesByLabel.entries()) {
      if (!otherActiveSessionInfoByLabel.has(tLbl) && count > 0) {
        upsertOtherSession(tLbl, {
          mode: otherMode,
          role: 'variant',
          paused: otherPausedSet.has(tLbl),
          sessionPaused: otherSessionPaused,
          openTradesCount: count,
        });
      }
    }
  }

  if (Array.isArray(sessionList)) {
    for (const s of sessionList) {
      if (!s) continue;
      const isSameSession = Boolean(strategyId && s.id && s.id === strategyId);
      const isExplicitlyActive = s.status === 'active';
      if (!isExplicitlyActive || isSameSession) continue;
      const sMode = s.trading_mode || s.config?.trading_mode || (s.config?.paper_mode ? 'paper' : 'live');
      const sBase = String(s.strategyLabel || s.config?.strategy_label || '').trim();
      const sVariants = Array.isArray(s.config?.strategy_variants)
        ? s.config.strategy_variants.map((v) => String(v?.strategy_label || '').trim()).filter(Boolean)
        : [];
      if (sBase && !otherActiveSessionInfoByLabel.has(sBase)) {
        upsertOtherSession(sBase, { mode: sMode, role: 'base', paused: false, sessionPaused: false, openTradesCount: 0 });
      }
      for (const lbl of sVariants) {
        if (lbl && !otherActiveSessionInfoByLabel.has(lbl)) {
          upsertOtherSession(lbl, { mode: sMode, role: 'variant', paused: false, sessionPaused: false, openTradesCount: 0 });
        }
      }
    }
  }

  const draftVariantLabels = new Set();
  if (Array.isArray(activeVariants)) {
    for (const v of activeVariants) {
      const lbl = String(v?.strategy_label || '').trim();
      if (lbl) draftVariantLabels.add(lbl);
    }
  }

  return {
    sessionActive: isActive,
    sessionPaused: isActive && Boolean(sessionPaused),
    liveMode,
    liveBaseLabel,
    liveVariantLabels,
    pausedSet,
    openTradesByLabel,
    otherActiveSessionInfoByLabel,
    draftBaseLabel: activeBasePresetName ? String(activeBasePresetName).trim() : null,
    draftVariantLabels,
  };
}

export function resolvePresetRuntimeStatus(presetOrName, runtimeContext = {}) {
  const name = typeof presetOrName === 'string'
    ? presetOrName.trim()
    : String(presetOrName?.name || '').trim();
  const innerLabel = typeof presetOrName === 'object' && presetOrName?.config?.strategy_label
    ? String(presetOrName.config.strategy_label).trim()
    : '';
  const candidateLabels = [];
  if (name) candidateLabels.push(name);
  if (innerLabel && innerLabel !== name) candidateLabels.push(innerLabel);

  const {
    sessionActive = false,
    sessionPaused = false,
    liveMode = null,
    liveBaseLabel = null,
    liveVariantLabels = new Set(),
    pausedSet = new Set(),
    openTradesByLabel = new Map(),
    otherActiveSessionInfoByLabel = new Map(),
  } = runtimeContext || {};

  const matchedBaseLabel = sessionActive && liveBaseLabel
    ? (candidateLabels.find((lbl) => lbl === liveBaseLabel) || null)
    : null;
  const isRunningBase = Boolean(matchedBaseLabel);

  const matchedVariantLabel = sessionActive && !isRunningBase && liveVariantLabels instanceof Set
    ? (candidateLabels.find((lbl) => liveVariantLabels.has(lbl)) || null)
    : null;
  const isRunningVariant = Boolean(matchedVariantLabel);

  let otherSessionInfo = null;
  if (otherActiveSessionInfoByLabel instanceof Map) {
    for (const lbl of candidateLabels) {
      if (otherActiveSessionInfoByLabel.has(lbl)) {
        otherSessionInfo = otherActiveSessionInfoByLabel.get(lbl);
        break;
      }
    }
  }
  const isOtherRunningSession = Boolean(!isRunningBase && !isRunningVariant && otherSessionInfo);
  const isInRunningSession = isRunningBase || isRunningVariant || isOtherRunningSession;

  let openTradesCount = 0;
  if (openTradesByLabel instanceof Map) {
    for (const lbl of candidateLabels) {
      openTradesCount += (openTradesByLabel.get(lbl) || 0);
    }
  }
  if (otherSessionInfo?.openTradesCount) {
    openTradesCount += otherSessionInfo.openTradesCount;
  }

  const runningMode = (isRunningBase || isRunningVariant)
    ? (liveMode || 'paper')
    : (otherSessionInfo?.mode || null);
  const runningModeLabel = formatModeLabel(runningMode);

  const isStrategyPaused = Boolean(
    (isRunningBase || isRunningVariant)
      ? (pausedSet instanceof Set && candidateLabels.some((lbl) => pausedSet.has(lbl)))
      : (isOtherRunningSession && otherSessionInfo?.paused)
  );
  const isSessionPaused = Boolean(
    (isRunningBase || isRunningVariant)
      ? sessionPaused
      : (isOtherRunningSession && otherSessionInfo?.sessionPaused)
  );

  let runtimeState = 'idle';
  if (isInRunningSession) {
    if (isStrategyPaused) {
      runtimeState = 'paused';
    } else if (isSessionPaused) {
      runtimeState = 'session_paused';
    } else {
      runtimeState = 'running';
    }
  } else if (openTradesCount > 0) {
    runtimeState = 'in_trade';
  }

  let statusLabel = 'Idle';
  let shortStatusLabel = 'Idle';
  if (runtimeState === 'running') {
    statusLabel = runningModeLabel ? `${runningModeLabel} · Running` : 'Running';
    shortStatusLabel = runningModeLabel ? `${runningModeLabel} Running` : 'Running';
  } else if (runtimeState === 'paused') {
    statusLabel = runningModeLabel ? `${runningModeLabel} · Paused` : 'Paused';
    shortStatusLabel = isOtherRunningSession && runningModeLabel ? `${runningModeLabel} Paused` : 'Paused';
  } else if (runtimeState === 'session_paused') {
    statusLabel = runningModeLabel ? `${runningModeLabel} · Session Paused` : 'Session Paused';
    shortStatusLabel = isOtherRunningSession && runningModeLabel ? `${runningModeLabel} Paused` : 'Session Paused';
  } else if (runtimeState === 'in_trade') {
    statusLabel = `${openTradesCount} Open Trade${openTradesCount === 1 ? '' : 's'}`;
    shortStatusLabel = `${openTradesCount} Open`;
  }

  // Variant removal guard: cannot remove a running variant or any variant with open trades
  let canRemoveVariant = true;
  let removeLockReason = null;
  if (openTradesCount > 0) {
    canRemoveVariant = false;
    removeLockReason = `Has ${openTradesCount} open trade${openTradesCount === 1 ? '' : 's'} — close trades before removing.`;
  } else if (isRunningVariant && runtimeState === 'running') {
    canRemoveVariant = false;
    removeLockReason = `Running in ${runningModeLabel || 'active'} session — pause this strategy first to remove it.`;
  }

  // Library deletion guard: protect running base, attached running/paused variants, other active sessions, or open trades
  let canDelete = true;
  let deleteLockReason = null;
  if (openTradesCount > 0) {
    canDelete = false;
    deleteLockReason = `Has ${openTradesCount} open trade${openTradesCount === 1 ? '' : 's'} — close open trades before deleting.`;
  } else if (isRunningBase) {
    canDelete = false;
    deleteLockReason = runtimeState === 'running'
      ? `Running Base in ${runningModeLabel || 'active'} session — stop session or promote another strategy first.`
      : `Active Base of ${runningModeLabel || 'active'} session (paused) — stop session or swap base before deleting.`;
  } else if (isRunningVariant && runtimeState === 'running') {
    canDelete = false;
    deleteLockReason = `Running Variant in ${runningModeLabel || 'active'} session — pause and remove variant first.`;
  } else if (isRunningVariant) {
    canDelete = false;
    deleteLockReason = `Paused Variant in ${runningModeLabel || 'active'} session — remove from variants and apply changes first.`;
  } else if (isOtherRunningSession) {
    canDelete = false;
    const otherRoleText = otherSessionInfo?.role === 'base' ? 'Base' : 'Variant';
    const otherStateText = runtimeState === 'running' ? 'running' : 'attached (paused)';
    deleteLockReason = `${otherRoleText} is ${otherStateText} in ${runningModeLabel || 'another'} session — switch to ${runningModeLabel || 'that'} mode to manage it first.`;
  }

  const isBaseLocked = isRunningBase;
  const isProtected = !canDelete || (isRunningVariant && !canRemoveVariant) || isBaseLocked;

  const searchTokens = [runtimeState, statusLabel.toLowerCase()];
  if (runningMode) searchTokens.push(runningMode);
  if (isProtected) searchTokens.push('locked', 'protected', 'unremovable');
  if (canDelete) searchTokens.push('removable', 'deletable');
  if (runtimeState === 'session_paused') searchTokens.push('paused');
  if (openTradesCount > 0) searchTokens.push('open', 'in trade');

  return {
    name,
    runtimeState,
    statusLabel,
    shortStatusLabel,
    runningMode,
    runningModeLabel,
    isRunningBase,
    isRunningVariant,
    isOtherRunningSession,
    isInRunningSession,
    isStrategyPaused,
    isSessionPaused,
    openTradesCount,
    canRemoveVariant,
    removeLockReason,
    canDelete,
    deleteLockReason,
    isBaseLocked,
    isProtected,
    lockReason: removeLockReason || deleteLockReason || null,
    searchTokens,
  };
}

export function partitionSelectedPresetsForDeletion(selectedNames, runtimeStatusByName) {
  const names = Array.isArray(selectedNames)
    ? selectedNames
    : (selectedNames instanceof Set ? Array.from(selectedNames) : []);
  const deletable = [];
  const blocked = [];

  for (const name of names) {
    if (!name) continue;
    const status = runtimeStatusByName instanceof Map
      ? runtimeStatusByName.get(name)
      : (runtimeStatusByName && typeof runtimeStatusByName === 'object' ? runtimeStatusByName[name] : null);
    if (status && status.canDelete === false) {
      blocked.push({
        name,
        reason: status.deleteLockReason || 'Currently active in a running session.',
      });
    } else {
      deletable.push(name);
    }
  }

  return { deletable, blocked };
}

export function filterAndGroupPresets(presets, options = {}) {
  const safeList = Array.isArray(presets) ? presets.filter((p) => p && typeof p.name === 'string') : [];
  const {
    search = '',
    modeFilter = 'all', // 'all' | 'live' | 'testnet' | 'paper' | 'variants'
    usageFilter = 'all', // 'all' | 'active' | 'added' | 'recent' | 'other'
    scopeFilter = 'all', // 'all' | 'dynamic' | 'static'
    timeframeFilter = 'all', // 'all' | '1m' | '5m' | '15m' | '1h' | '4h' | '1d' | ...
    sideFilter = 'all', // 'all' | 'both' | 'long' | 'short'
    backtestFilter = 'all', // 'all' | 'with_bt' | 'without_bt'
    sortBy = 'default', // 'default' | 'newest' | 'oldest' | 'name_asc' | 'name_desc' | 'risk_asc' | 'risk_desc'
    activeBasePresetName = null,
    activeVariants = [],
    sessionRecency = {},
    recentlyUsedNames = [],
    recentlyAddedNames = [],
    addedTsByName = {},
    recentlyAddedWindowMs = RECENTLY_ADDED_WINDOW_MS,
    nowMs = Date.now(),
    runtimeStatusByName = null,
  } = options;

  const variantOrderMap = new Map();
  (Array.isArray(activeVariants) ? activeVariants : []).forEach((v, idx) => {
    if (v?.strategy_label && !variantOrderMap.has(v.strategy_label)) {
      variantOrderMap.set(v.strategy_label, idx);
    }
  });

  const activeSessionNames = sessionRecency?.activeNames instanceof Set
    ? sessionRecency.activeNames
    : new Set(Array.isArray(sessionRecency?.activeNames) ? sessionRecency.activeNames : []);

  const lastUsedTsByName = sessionRecency?.lastUsedTsByName instanceof Map
    ? sessionRecency.lastUsedTsByName
    : new Map(Object.entries(sessionRecency?.lastUsedTsByName || {}));

  const addedTsMap = addedTsByName instanceof Map
    ? addedTsByName
    : new Map(Object.entries(addedTsByName || {}));

  const searchLower = String(search || '').toLowerCase().trim();

  const baseFiltered = safeList.filter((p) => {
    const cfg = p.config || {};
    const pMode = cfg.trading_mode || (cfg.paper_mode ? 'paper' : 'live');
    const isDynamic = cfg.global_scanner_enabled !== false;
    const pTf = typeof cfg.scan_interval === 'string' ? cfg.scan_interval.trim() : '';
    const pSide = String(cfg.entry_side || 'both').toLowerCase();
    const hasBt = hasPresetBacktestConfig(p);

    if (searchLower) {
      const nameMatch = p.name.toLowerCase().includes(searchLower);
      const labelMatch = String(cfg.strategy_label || '').toLowerCase().includes(searchLower);
      const modeMatch = String(pMode || '').toLowerCase().includes(searchLower);
      const tfMatch = pTf.toLowerCase() === searchLower;
      const scopeMatch = (isDynamic ? 'dynamic' : 'static') === searchLower;
      const sideMatch = pSide === searchLower;
      const signalMatch = Array.isArray(cfg.enabled_signals) && cfg.enabled_signals.some((s) => String(s || '').toLowerCase().includes(searchLower));
      const rt = runtimeStatusByName instanceof Map ? runtimeStatusByName.get(p.name) : null;
      const statusMatch = Boolean(rt && Array.isArray(rt.searchTokens) && rt.searchTokens.some((tok) => tok.includes(searchLower)));
      if (!nameMatch && !labelMatch && !modeMatch && !tfMatch && !scopeMatch && !sideMatch && !signalMatch && !statusMatch) {
        return false;
      }
    }

    if (modeFilter !== 'all') {
      if (modeFilter === 'variants') {
        if (!variantOrderMap.has(p.name)) return false;
      } else if (pMode !== modeFilter) {
        return false;
      }
    }

    if (scopeFilter === 'dynamic' && !isDynamic) return false;
    if (scopeFilter === 'static' && isDynamic) return false;

    if (timeframeFilter !== 'all' && pTf !== timeframeFilter) return false;

    if (sideFilter !== 'all' && pSide !== sideFilter) return false;

    if (backtestFilter === 'with_bt' && !hasBt) return false;
    if (backtestFilter === 'without_bt' && hasBt) return false;

    return true;
  });

  const metaByName = new Map();
  const context = {
    activeBasePresetName,
    variantOrderMap,
    activeSessionNames,
    recentlyUsedNames: Array.isArray(recentlyUsedNames) ? recentlyUsedNames : [],
    lastUsedTsByName,
    recentlyAddedNames: Array.isArray(recentlyAddedNames) ? recentlyAddedNames : [],
    addedTsByName: addedTsMap,
    recentlyAddedWindowMs,
    nowMs,
  };

  for (const p of baseFiltered) {
    metaByName.set(p.name, classifyPresetUsage(p, context));
  }

  const compareDefault = (a, b) => {
    const metaA = metaByName.get(a.name);
    const metaB = metaByName.get(b.name);
    if (metaA.tier !== metaB.tier) return metaA.tier - metaB.tier;

    if (metaA.tier === 1) {
      return (variantOrderMap.get(a.name) ?? 0) - (variantOrderMap.get(b.name) ?? 0);
    }

    if (metaA.tier === 3) {
      const idxA = context.recentlyUsedNames.indexOf(a.name);
      const idxB = context.recentlyUsedNames.indexOf(b.name);
      if (idxA !== -1 && idxB !== -1 && idxA !== idxB) return idxA - idxB;
      if (idxA !== -1 && idxB === -1) return -1;
      if (idxB !== -1 && idxA === -1) return 1;
      if (metaA.lastUsedTs !== metaB.lastUsedTs) return metaB.lastUsedTs - metaA.lastUsedTs;
    }

    if (metaA.tier === 4) {
      if (metaA.addedTs !== metaB.addedTs) return metaB.addedTs - metaA.addedTs;
      const idxA = context.recentlyAddedNames.indexOf(a.name);
      const idxB = context.recentlyAddedNames.indexOf(b.name);
      if (idxA !== -1 && idxB !== -1 && idxA !== idxB) return idxA - idxB;
      if (idxA !== -1 && idxB === -1) return -1;
      if (idxB !== -1 && idxA === -1) return 1;
    }

    return a.name.localeCompare(b.name);
  };

  const compareCustomSort = (a, b) => {
    const metaA = metaByName.get(a.name);
    const metaB = metaByName.get(b.name);
    if (sortBy === 'newest') {
      if (metaA.addedTs !== metaB.addedTs) return metaB.addedTs - metaA.addedTs;
      return a.name.localeCompare(b.name);
    }
    if (sortBy === 'oldest') {
      const aTs = metaA.addedTs > 0 ? metaA.addedTs : Number.MAX_SAFE_INTEGER;
      const bTs = metaB.addedTs > 0 ? metaB.addedTs : Number.MAX_SAFE_INTEGER;
      if (aTs !== bTs) return aTs - bTs;
      return a.name.localeCompare(b.name);
    }
    if (sortBy === 'name_asc') {
      return a.name.localeCompare(b.name);
    }
    if (sortBy === 'name_desc') {
      return b.name.localeCompare(a.name);
    }
    if (sortBy === 'risk_asc' || sortBy === 'risk_desc') {
      const rA = Number(a?.config?.risk_pct_per_trade ?? 0);
      const rB = Number(b?.config?.risk_pct_per_trade ?? 0);
      if (rA !== rB) return sortBy === 'risk_asc' ? rA - rB : rB - rA;
      return a.name.localeCompare(b.name);
    }
    return compareDefault(a, b);
  };

  const comparator = sortBy && sortBy !== 'default' ? compareCustomSort : compareDefault;

  const groups = {
    active: [],
    added: [],
    recent: [],
    other: [],
  };

  for (const p of baseFiltered) {
    const meta = metaByName.get(p.name);
    groups[meta.group].push(p);
  }

  groups.active.sort(comparator);
  groups.added.sort(comparator);
  groups.recent.sort(comparator);
  groups.other.sort(comparator);

  const counts = {
    all: baseFiltered.length,
    active: groups.active.length,
    added: groups.added.length,
    recent: groups.recent.length,
    other: groups.other.length,
  };

  let items;
  if (usageFilter === 'active') {
    items = groups.active;
  } else if (usageFilter === 'added') {
    items = groups.added;
  } else if (usageFilter === 'recent') {
    items = groups.recent;
  } else if (usageFilter === 'other') {
    items = groups.other;
  } else if (sortBy && sortBy !== 'default') {
    items = [...baseFiltered].sort(compareCustomSort);
  } else {
    items = [...groups.active, ...groups.added, ...groups.recent, ...groups.other];
  }

  return {
    items,
    groups,
    counts,
    metaByName,
  };
}
