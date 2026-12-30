import { engineStorageKey } from './engineMode.js';
import {
  extractPresetCreatedTs,
  formatRelativePresetAge,
  RECENTLY_ADDED_WINDOW_MS,
} from './presetFiltering.js';

const RECENT_UPDATED_WINDOW_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

const TIMEFRAME_ORDER = [
  '1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '8h', '12h', '1d', '3d', '1w', '1M',
];

function getTimeframeRank(tf) {
  const idx = TIMEFRAME_ORDER.indexOf(String(tf || ''));
  return idx === -1 ? 999 : idx;
}

function formatModeBadge(mode) {
  const m = String(mode || '').toLowerCase();
  if (m === 'live') return 'Live';
  if (m === 'testnet') return 'Testnet';
  return 'Paper';
}

function parseTimestampMs(raw) {
  if (!raw) return 0;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : 0;
  const ms = Date.parse(String(raw));
  return Number.isFinite(ms) ? ms : 0;
}

export function loadRecentlyUsedPresetNames() {
  try {
    if (typeof localStorage === 'undefined') return [];
    const stored = localStorage.getItem(engineStorageKey('recently_used_presets'));
    const parsed = stored ? JSON.parse(stored) : [];
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string' && x.trim()) : [];
  } catch {
    return [];
  }
}

export function loadRecentlyAddedPresetEntries() {
  const names = [];
  const addedTsByName = new Map();
  try {
    if (typeof localStorage === 'undefined') return { names, addedTsByName };
    const stored = localStorage.getItem(engineStorageKey('recently_added_presets'));
    const parsed = stored ? JSON.parse(stored) : [];
    if (!Array.isArray(parsed)) return { names, addedTsByName };
    for (const entry of parsed) {
      if (!entry || typeof entry.name !== 'string') continue;
      const clean = entry.name.trim();
      if (!clean) continue;
      if (!names.includes(clean)) names.push(clean);
      const ts = Number(entry.ts || 0);
      if (Number.isFinite(ts) && ts > 0 && !addedTsByName.has(clean)) {
        addedTsByName.set(clean, ts);
      }
    }
  } catch {
    // Ignore storage read errors
  }
  return { names, addedTsByName };
}

export function recordRecentlyUsedPresetName(name) {
  const clean = String(name || '').trim();
  if (!clean) return loadRecentlyUsedPresetNames();
  const prev = loadRecentlyUsedPresetNames();
  const updated = [clean, ...prev.filter((n) => n !== clean)].slice(0, 12);
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(engineStorageKey('recently_used_presets'), JSON.stringify(updated));
    }
  } catch {
    // Ignore storage quota errors
  }
  return updated;
}

/**
 * Organizes saved presets for the Backtest selector with:
 *  - Dedicated Recently Added tracking (matching Config Presets: newly created/imported or created_at <= 7d)
 *  - Multi-signal recency (recently backtested, recently used in Config/Backtest, recently updated)
 *  - Quick filters ('all' | 'added' | 'recent' | 'active')
 *  - Grouping modes ('recency' | 'timeframe' | 'mode')
 *  - Rich metadata lines & searchable keywords for BrandedSelect
 */
export function organizeBacktestPresets(
  presets,
  {
    filter = 'all', // 'all' | 'added' | 'recent' | 'active'
    groupBy = 'recency', // 'recency' | 'timeframe' | 'mode'
    activeBaseLabel = null,
    activeVariantLabels = [],
    recentlyUsedNames = [],
    recentlyAddedNames = [],
    addedTsByName = null,
    recentlyAddedWindowMs = RECENTLY_ADDED_WINDOW_MS,
    savedRuns = [],
    nowMs = Date.now(),
  } = {},
) {
  const safeList = Array.isArray(presets)
    ? presets.filter((p) => p && typeof p.name === 'string' && p.name.trim())
    : [];

  const activeVariantSet = new Set(
    (Array.isArray(activeVariantLabels) ? activeVariantLabels : [])
      .map((s) => String(s || '').trim())
      .filter(Boolean),
  );
  const cleanBase = activeBaseLabel ? String(activeBaseLabel).trim() : null;

  const recentUseRankMap = new Map();
  (Array.isArray(recentlyUsedNames) ? recentlyUsedNames : []).forEach((n, idx) => {
    const clean = String(n || '').trim();
    if (clean && !recentUseRankMap.has(clean)) {
      recentUseRankMap.set(clean, idx);
    }
  });

  const recentAddedRankMap = new Map();
  (Array.isArray(recentlyAddedNames) ? recentlyAddedNames : []).forEach((n, idx) => {
    const clean = String(n || '').trim();
    if (clean && !recentAddedRankMap.has(clean)) {
      recentAddedRankMap.set(clean, idx);
    }
  });

  const addedTsMap = addedTsByName instanceof Map
    ? addedTsByName
    : (addedTsByName && typeof addedTsByName === 'object'
      ? new Map(Object.entries(addedTsByName))
      : new Map());

  // Map preset name or strategy_label -> latest backtest timestamp
  const lastTestedByKey = new Map();
  if (Array.isArray(savedRuns)) {
    for (const run of savedRuns) {
      if (!run) continue;
      const ts = parseTimestampMs(run.savedAt);
      if (ts <= 0) continue;
      const keys = [
        run.strategyLabel,
        run.config?.strategy_label,
      ]
        .map((k) => String(k || '').trim())
        .filter(Boolean);
      for (const k of keys) {
        const prev = lastTestedByKey.get(k) || 0;
        if (ts > prev) lastTestedByKey.set(k, ts);
      }
    }
  }

  const enriched = safeList.map((preset) => {
    const cfg = preset.config || {};
    const name = preset.name.trim();
    const strategyLabel = String(cfg.strategy_label || '').trim();
    const timeframe = String(cfg.scan_interval || '5m');
    const rawMode = cfg.trading_mode || (cfg.paper_mode ? 'paper' : 'live');
    const modeLabel = formatModeBadge(rawMode);
    const riskPct = cfg.risk_pct_per_trade ?? 1.0;

    const isActiveBase = Boolean(cleanBase && (name === cleanBase || strategyLabel === cleanBase));
    const isActiveVariant = Boolean(
      activeVariantSet.has(name) || (strategyLabel && activeVariantSet.has(strategyLabel)),
    );
    const isActive = isActiveBase || isActiveVariant;

    const lastTestedTs = Math.max(
      lastTestedByKey.get(name) || 0,
      strategyLabel ? (lastTestedByKey.get(strategyLabel) || 0) : 0,
    );
    const recentUseRank = recentUseRankMap.has(name)
      ? recentUseRankMap.get(name)
      : (strategyLabel && recentUseRankMap.has(strategyLabel) ? recentUseRankMap.get(strategyLabel) : -1);

    const addedTs = extractPresetCreatedTs(preset, addedTsMap);
    const recentAddedRank = recentAddedRankMap.has(name)
      ? recentAddedRankMap.get(name)
      : (strategyLabel && recentAddedRankMap.has(strategyLabel) ? recentAddedRankMap.get(strategyLabel) : -1);
    const isWithinAddedWindow = addedTs > 0 && (nowMs - addedTs) <= recentlyAddedWindowMs;
    const isRecentlyAdded = recentAddedRank !== -1 || isWithinAddedWindow;

    const updatedTs = Math.max(
      parseTimestampMs(preset.updated_at),
      parseTimestampMs(preset.created_at),
      addedTs,
    );
    const isRecentlyUpdated = updatedTs > 0 && (nowMs - updatedTs) <= RECENT_UPDATED_WINDOW_MS;
    const isUsedOrTested = lastTestedTs > 0 || recentUseRank !== -1;
    const isRecent = isUsedOrTested || isRecentlyUpdated;

    // Build concise human-readable recency suffix
    let recencyNote = null;
    if (isRecentlyAdded) {
      const addedAge = addedTs > 0 ? formatRelativePresetAge(addedTs, nowMs) : null;
      const addedLabel = addedAge ? `Added ${addedAge}` : 'Recently added';
      if (lastTestedTs > 0) {
        const testedAge = formatRelativePresetAge(lastTestedTs, nowMs);
        recencyNote = `${addedLabel} · ${testedAge ? `Tested ${testedAge}` : 'Tested'}`;
      } else {
        recencyNote = addedLabel;
      }
    } else if (lastTestedTs > 0) {
      const age = formatRelativePresetAge(lastTestedTs, nowMs);
      recencyNote = age ? `Tested ${age}` : 'Recently tested';
    } else if (recentUseRank !== -1) {
      recencyNote = 'Recently used';
    } else if (updatedTs > 0) {
      const age = formatRelativePresetAge(updatedTs, nowMs);
      recencyNote = age ? `Updated ${age}` : null;
    }

    const btCfg = cfg.backtest_config && typeof cfg.backtest_config === 'object' && !Array.isArray(cfg.backtest_config)
      ? cfg.backtest_config
      : null;
    const btDays = btCfg && Number.isFinite(Number(btCfg.days)) && Number(btCfg.days) >= 1
      ? Math.round(Number(btCfg.days))
      : null;
    const btSymsCount = btCfg && Array.isArray(btCfg.symbols) ? btCfg.symbols.filter(Boolean).length : 0;
    const hasBacktestConfig = Boolean(btCfg && Object.keys(btCfg).length > 0);
    const btSummary = hasBacktestConfig
      ? `BT${btDays ? ` ${btDays}d` : ''}${btSymsCount > 0 ? `/${btSymsCount}p` : ''}`
      : null;

    const metaParts = [timeframe, `${riskPct}% risk`, modeLabel];
    if (btSummary) metaParts.push(btSummary);
    if (isActiveBase) metaParts.push('Active Base');
    else if (isActiveVariant) metaParts.push('Active Variant');
    const meta = metaParts.join(' · ');

    const descParts = [...metaParts];
    if (recencyNote) descParts.push(recencyNote);

    const timelineKind = isRecentlyAdded
      ? 'added'
      : isActive
        ? 'active'
        : lastTestedTs > 0
          ? 'tested'
          : recentUseRank !== -1
            ? 'used'
            : isRecentlyUpdated
              ? 'updated'
              : 'other';

    const recencyTs = timelineKind === 'added'
      ? Math.max(addedTs, lastTestedTs, updatedTs)
      : timelineKind === 'tested'
        ? lastTestedTs
        : Math.max(updatedTs, addedTs);

    const label = strategyLabel && strategyLabel !== name
      ? `${name} — ${strategyLabel}`
      : name;

    const signalsText = Array.isArray(cfg.enabled_signals) ? cfg.enabled_signals.join(' ') : '';
    const keywords = [
      name,
      strategyLabel,
      timeframe,
      modeLabel,
      signalsText,
      hasBacktestConfig ? 'backtest config preset bt' : '',
      isActive ? 'active running current' : '',
      isRecentlyAdded ? 'added new newly imported created' : '',
      isRecent ? 'recent latest' : '',
      lastTestedTs > 0 ? 'tested backtest' : '',
    ]
      .filter(Boolean)
      .join(' ');

    return {
      preset,
      name,
      label,
      meta,
      recencyNote,
      recencyTs,
      timelineKind,
      description: descParts.join(' · '),
      keywords,
      timeframe,
      timeframeRank: getTimeframeRank(timeframe),
      modeLabel,
      hasBacktestConfig,
      isActive,
      isActiveBase,
      isActiveVariant,
      isRecentlyAdded,
      isUsedOrTested,
      isRecentlyUpdated,
      isRecent,
      addedTs,
      recentAddedRank,
      lastTestedTs,
      recentUseRank,
      updatedTs,
    };
  });

  // Sort comparator: most recent / relevant first
  const compareByRecency = (a, b) => {
    if (a.lastTestedTs !== b.lastTestedTs) return b.lastTestedTs - a.lastTestedTs;
    const aUsed = a.recentUseRank !== -1;
    const bUsed = b.recentUseRank !== -1;
    if (aUsed !== bUsed) return aUsed ? -1 : 1;
    if (aUsed && bUsed && a.recentUseRank !== b.recentUseRank) {
      return a.recentUseRank - b.recentUseRank;
    }
    if (a.updatedTs !== b.updatedTs) return b.updatedTs - a.updatedTs;
    return a.name.localeCompare(b.name);
  };

  // Sort comparator: newest added first
  const compareByAdded = (a, b) => {
    if (a.addedTs !== b.addedTs) return b.addedTs - a.addedTs;
    const aRanked = a.recentAddedRank !== -1;
    const bRanked = b.recentAddedRank !== -1;
    if (aRanked !== bRanked) return aRanked ? -1 : 1;
    if (aRanked && bRanked && a.recentAddedRank !== b.recentAddedRank) {
      return a.recentAddedRank - b.recentAddedRank;
    }
    return compareByRecency(a, b);
  };

  const counts = {
    all: enriched.length,
    added: enriched.filter((e) => e.isRecentlyAdded).length,
    recent: enriched.filter((e) => e.isRecent).length,
    active: enriched.filter((e) => e.isActive).length,
  };

  let filtered = enriched;
  if (filter === 'added') {
    filtered = enriched.filter((e) => e.isRecentlyAdded);
  } else if (filter === 'recent') {
    filtered = enriched.filter((e) => e.isRecent);
  } else if (filter === 'active') {
    filtered = enriched.filter((e) => e.isActive);
  }

  const bucketComparator = filter === 'added' ? compareByAdded : compareByRecency;

  // Group and order items according to groupBy
  let groupedEntries = [];
  if (groupBy === 'timeframe') {
    const byTf = new Map();
    for (const item of filtered) {
      const key = item.timeframe;
      if (!byTf.has(key)) byTf.set(key, []);
      byTf.get(key).push(item);
    }
    const sortedTfs = Array.from(byTf.keys()).sort((a, b) => {
      const diff = getTimeframeRank(a) - getTimeframeRank(b);
      return diff !== 0 ? diff : a.localeCompare(b);
    });
    for (const tf of sortedTfs) {
      const bucket = byTf.get(tf).sort(bucketComparator);
      for (const item of bucket) {
        groupedEntries.push({
          ...item,
          group: `${tf} Timeframe (${bucket.length})`,
        });
      }
    }
  } else if (groupBy === 'mode') {
    const modeOrder = ['Paper', 'Live', 'Testnet'];
    const byMode = new Map();
    for (const item of filtered) {
      const key = item.modeLabel;
      if (!byMode.has(key)) byMode.set(key, []);
      byMode.get(key).push(item);
    }
    const sortedModes = Array.from(byMode.keys()).sort((a, b) => {
      const ia = modeOrder.indexOf(a);
      const ib = modeOrder.indexOf(b);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });
    for (const mode of sortedModes) {
      const bucket = byMode.get(mode).sort(bucketComparator);
      for (const item of bucket) {
        groupedEntries.push({
          ...item,
          group: `${mode} Mode (${bucket.length})`,
        });
      }
    }
  } else if (filter === 'added') {
    const sortedAdded = [...filtered].sort(compareByAdded);
    for (const item of sortedAdded) {
      groupedEntries.push({
        ...item,
        group: `Recently Added (${sortedAdded.length})`,
      });
    }
  } else {
    // Default: 'recency' grouping — keep Recently Added clearly separated at the top so newly added presets are easy to find & test
    const recentlyAddedBucket = [];
    const activeBucket = [];
    const usedOrTestedBucket = [];
    const recentlyUpdatedBucket = [];
    const otherBucket = [];

    for (const item of filtered) {
      if (item.isRecentlyAdded && !item.isActive) recentlyAddedBucket.push(item);
      else if (item.isActive) activeBucket.push(item);
      else if (item.isUsedOrTested) usedOrTestedBucket.push(item);
      else if (item.isRecentlyUpdated) recentlyUpdatedBucket.push(item);
      else otherBucket.push(item);
    }

    recentlyAddedBucket.sort(compareByAdded);
    activeBucket.sort((a, b) => {
      if (a.isActiveBase !== b.isActiveBase) return a.isActiveBase ? -1 : 1;
      return compareByRecency(a, b);
    });
    usedOrTestedBucket.sort(compareByRecency);
    recentlyUpdatedBucket.sort(compareByRecency);
    otherBucket.sort(compareByRecency);

    const pushBucket = (bucket, label) => {
      for (const item of bucket) {
        groupedEntries.push({ ...item, group: `${label} (${bucket.length})` });
      }
    };

    if (recentlyAddedBucket.length > 0) pushBucket(recentlyAddedBucket, 'Recently Added');
    if (activeBucket.length > 0) pushBucket(activeBucket, 'Active in Session');
    if (usedOrTestedBucket.length > 0) pushBucket(usedOrTestedBucket, 'Recently Used & Tested');
    if (recentlyUpdatedBucket.length > 0) pushBucket(recentlyUpdatedBucket, 'Recently Updated');
    if (otherBucket.length > 0) pushBucket(otherBucket, 'All Other Presets');
  }

  const options = groupedEntries.map((entry) => ({
    value: entry.name,
    label: entry.label,
    meta: entry.meta,
    recencyNote: entry.recencyNote,
    recencyTs: entry.recencyTs,
    timelineKind: entry.timelineKind,
    timeframe: entry.timeframe,
    modeLabel: entry.modeLabel,
    isActive: entry.isActive,
    isRecentlyAdded: entry.isRecentlyAdded,
    description: entry.description,
    group: entry.group,
    keywords: entry.keywords,
  }));

  // Best default preset when none selected yet: most recent/active overall
  const overallSorted = [...enriched].sort((a, b) => {
    if (a.isUsedOrTested !== b.isUsedOrTested) return a.isUsedOrTested ? -1 : 1;
    if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
    if (a.isRecentlyAdded !== b.isRecentlyAdded) return a.isRecentlyAdded ? -1 : 1;
    return compareByRecency(a, b);
  });

  return {
    options,
    counts,
    defaultPresetName: overallSorted[0]?.name || '',
  };
}
