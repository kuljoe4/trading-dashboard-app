import { isSignalLayer } from './signalIdentity.js';

/**
 * Entry signal groups.
 *
 * Groups with `exclusive: true` enforce single-select (0 or 1 active base signal per group)
 * so overlapping regime/confirmation filters cannot be accidentally stacked with AND logic
 * and starve trade entries.
 *
 * Groups with `exclusive: false` remain multi-select so users can combine complementary
 * entry triggers and moving-average structures across timeframes.
 */
export const ENTRY_SIGNAL_GROUPS = [
  {
    id: 'trend_regime',
    label: 'Trend / Anti-Chop Regime',
    shortLabel: 'Trend Regime',
    exclusive: true,
    signals: ['adx', 'efficiency_ratio', 'choppiness', 'ema_slope'],
  },
  {
    id: 'vol_regime',
    label: 'Volume & Volatility Filter',
    shortLabel: 'Vol / Volume',
    exclusive: true,
    signals: ['relative_volume', 'atr_percentile'],
  },
  {
    id: 'value_band',
    label: 'Range & Fair-Value Band',
    shortLabel: 'Range / VWAP',
    exclusive: true,
    signals: ['vwap_filter', 'noise_band'],
  },
  {
    id: 'momentum_triggers',
    label: 'Momentum & MACD Triggers',
    shortLabel: 'Momentum',
    exclusive: false,
    signals: [
      'macd_impulse',
      'macd_pbc',
      'macd_divergence',
      'macd_fade',
      'momentum_pullback',
      'momentum_pct',
      'engulfing',
      'knife_catch',
      'bnf_deviation',
    ],
  },
  {
    id: 'trend_structure',
    label: 'Moving Averages & Structure',
    shortLabel: 'MA & Trend',
    exclusive: false,
    signals: [
      'ema_dual',
      'ema_dual_cross',
      'ema_dual_close',
      'ema_close',
      'ema_price_cross',
      'ma',
      'supertrend',
      'bnf_ma_exit',
    ],
  },
  {
    id: 'breakout_triggers',
    label: 'Breakout Triggers',
    shortLabel: 'Breakouts',
    exclusive: false,
    signals: ['breakout_hl', 'htf_breakout', 'trigger_candle_exit', 'ma_compression'],
  },
];

const SIGNAL_TO_GROUP = new Map();
const GROUP_BY_ID = new Map();

for (const group of ENTRY_SIGNAL_GROUPS) {
  GROUP_BY_ID.set(group.id, group);
  for (const sigKey of group.signals) {
    SIGNAL_TO_GROUP.set(sigKey, group);
  }
}

export function getEntrySignalGroup(baseKey) {
  return SIGNAL_TO_GROUP.get(baseKey) || null;
}

export function getExclusiveEntryGroup(baseKey) {
  const group = SIGNAL_TO_GROUP.get(baseKey);
  return group && group.exclusive ? group : null;
}

export function getEntrySignalGroupById(groupId) {
  return GROUP_BY_ID.get(groupId) || null;
}

function removeSignalsAndLayers(prev, keysToRemove) {
  if (!keysToRemove || keysToRemove.length === 0) {
    return {
      enabled_signals: Array.isArray(prev.enabled_signals) ? [...prev.enabled_signals] : [],
      signal_timeframes: { ...(prev.signal_timeframes || {}) },
      required_signals: Array.isArray(prev.required_signals) ? [...prev.required_signals] : undefined,
      removedRequired: false,
    };
  }

  const matchesRemoved = (sig) =>
    keysToRemove.some((baseKey) => sig === baseKey || isSignalLayer(sig, baseKey));

  const currentEntry = Array.isArray(prev.enabled_signals) ? prev.enabled_signals : [];
  const nextEntry = currentEntry.filter((sig) => !matchesRemoved(sig));

  const nextTimeframes = { ...(prev.signal_timeframes || {}) };
  for (const tfKey of Object.keys(nextTimeframes)) {
    if (matchesRemoved(tfKey)) {
      delete nextTimeframes[tfKey];
    }
  }

  let nextRequired = prev.required_signals;
  let removedRequired = false;
  if (Array.isArray(prev.required_signals)) {
    nextRequired = prev.required_signals.filter((sig) => {
      if (matchesRemoved(sig)) {
        removedRequired = true;
        return false;
      }
      return true;
    });
  }

  return {
    enabled_signals: nextEntry,
    signal_timeframes: nextTimeframes,
    required_signals: nextRequired,
    removedRequired,
  };
}

/**
 * Pure state transition for toggling an entry signal with exclusive-group enforcement.
 * - Turning OFF removes the signal and all of its chained layers.
 * - Turning ON adds the signal, and if it belongs to an exclusive group, automatically
 *   deselects any active sibling signals (and their layers) in that same group.
 */
export function toggleEntrySignalWithExclusivity(prev, baseKey, active, options = {}) {
  const { getSignalParamsSchema } = options;
  const next = { ...prev };

  if (active) {
    const cleaned = removeSignalsAndLayers(prev, [baseKey]);
    next.enabled_signals = cleaned.enabled_signals;
    next.signal_timeframes = cleaned.signal_timeframes;
    if (cleaned.required_signals !== undefined) {
      next.required_signals = cleaned.required_signals;
    }
    return next;
  }

  const exclusiveGroup = getExclusiveEntryGroup(baseKey);
  const siblingsToRemove = exclusiveGroup
    ? exclusiveGroup.signals.filter((k) => k !== baseKey)
    : [];

  const cleaned = removeSignalsAndLayers(prev, siblingsToRemove);
  const alreadyPresent = cleaned.enabled_signals.includes(baseKey);
  next.enabled_signals = alreadyPresent
    ? cleaned.enabled_signals
    : [...cleaned.enabled_signals, baseKey];
  next.signal_timeframes = {
    ...cleaned.signal_timeframes,
    [baseKey]: cleaned.signal_timeframes[baseKey] || 'default',
  };

  if (cleaned.required_signals !== undefined) {
    const shouldTransferRequired =
      cleaned.removedRequired &&
      prev.signal_logic === 'combo' &&
      !cleaned.required_signals.includes(baseKey);
    next.required_signals = shouldTransferRequired
      ? [...cleaned.required_signals, baseKey]
      : cleaned.required_signals;
  }

  if (typeof getSignalParamsSchema === 'function') {
    const schema = getSignalParamsSchema(
      baseKey,
      baseKey,
      true,
      (prev.exit_signals || []).includes(baseKey),
    );
    schema.forEach((field) => {
      if (next[field.key] === undefined) {
        next[field.key] = field.defaultValue;
      }
    });
  }

  return next;
}

/**
 * Resolves a legacy config that has >1 active signals inside an exclusive group
 * by keeping `keepBaseKey` (or the first active signal in the group) and removing siblings.
 */
export function trimExclusiveGroupToSingle(prev, groupId, keepBaseKey = null) {
  const group = getEntrySignalGroupById(groupId);
  if (!group || !group.exclusive) return prev;

  const currentEntry = Array.isArray(prev.enabled_signals) ? prev.enabled_signals : [];
  const activeInGroup = group.signals.filter((k) => currentEntry.includes(k));
  if (activeInGroup.length <= 1) return prev;

  const targetKeep = keepBaseKey && activeInGroup.includes(keepBaseKey)
    ? keepBaseKey
    : activeInGroup[0];
  const toRemove = activeInGroup.filter((k) => k !== targetKeep);
  const cleaned = removeSignalsAndLayers(prev, toRemove);

  const next = {
    ...prev,
    enabled_signals: cleaned.enabled_signals,
    signal_timeframes: cleaned.signal_timeframes,
  };
  if (cleaned.required_signals !== undefined) {
    next.required_signals = cleaned.required_signals;
  }
  return next;
}

/**
 * Partitions a list of visible signal tuples (`[key, label, desc]`) into ordered group buckets.
 * Preserves any unknown future signals in an "Other Signals" fallback bucket.
 */
export function groupSignalsForDisplay(visibleSignals, activeSet = new Set()) {
  const byGroupId = new Map();
  const ungrouped = [];

  for (const sig of visibleSignals) {
    const key = sig[0];
    const group = getEntrySignalGroup(key);
    if (group) {
      if (!byGroupId.has(group.id)) {
        byGroupId.set(group.id, []);
      }
      byGroupId.get(group.id).push(sig);
    } else {
      ungrouped.push(sig);
    }
  }

  const sections = [];
  for (const group of ENTRY_SIGNAL_GROUPS) {
    const items = byGroupId.get(group.id);
    if (!items || items.length === 0) continue;
    const activeItems = items.filter((s) => activeSet.has(s[0]));
    sections.push({
      ...group,
      items,
      activeItems,
    });
  }

  if (ungrouped.length > 0) {
    sections.push({
      id: 'other',
      label: 'Other Signals',
      shortLabel: 'Other',
      exclusive: false,
      signals: ungrouped.map((s) => s[0]),
      items: ungrouped,
      activeItems: ungrouped.filter((s) => activeSet.has(s[0])),
    });
  }

  return sections;
}
