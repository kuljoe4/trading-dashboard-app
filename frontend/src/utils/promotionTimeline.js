import { isClosedValidTrade, getTradeExitMs } from './periodicPerformance.js';
import { formatRiskPct, PAST_WEEK_WINDOW_DAYS } from './strategyPromotion.js';
import {
  CONFIG_DIFF_COALESCE_WINDOW_MS,
  MAX_CONFIG_DIFF_ITEMS,
  coalesceConfigChangePair,
  formatConfigDiffSummary,
} from './configDiff.js';

export const PROMOTION_EVENTS_STORAGE_KEY = 'momentum_promotion_events_v1';
export const MAX_LOCAL_PROMOTION_EVENTS = 200;

const MS_MINUTE = 60 * 1000;
const MS_HOUR = 60 * MS_MINUTE;
const MS_DAY = 24 * MS_HOUR;

const VALID_CONFIG_CATEGORIES = new Set(['risk', 'exit', 'signals', 'scope']);

/**
 * Formats a positive millisecond duration into a compact, scannable tabular label.
 * Examples: "14d 6h", "6h 22m", "42m", "<1m"
 */
export function formatDurationCompact(ms) {
  const num = Number(ms);
  if (!Number.isFinite(num) || num < 0) return '—';
  if (num < MS_MINUTE) return '<1m';

  const totalMinutes = Math.floor(num / MS_MINUTE);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;

  if (days >= 30) {
    return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  }
  if (days > 0) {
    return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  }
  if (hours > 0) {
    return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  }
  return `${minutes}m`;
}

/**
 * Formats a duration in decimal days when >= 1 day (e.g. "7.3d"), or hours/mins otherwise.
 */
export function formatDurationDays(ms) {
  const num = Number(ms);
  if (!Number.isFinite(num) || num < 0) return '—';
  if (num >= MS_DAY) {
    const days = num / MS_DAY;
    return `${days.toFixed(1)}d`;
  }
  return formatDurationCompact(num);
}

/**
 * Formats relative time ago for a timestamp relative to nowTs.
 */
export function formatRelativeAge(tsMs, nowTs = Date.now()) {
  const ts = Number(tsMs);
  if (!Number.isFinite(ts) || ts <= 0) return '—';
  const diff = Math.max(0, nowTs - ts);
  if (diff < MS_MINUTE) return 'just now';
  return `${formatDurationCompact(diff)} ago`;
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Formats a UTC/local timestamp consistently without heavy Intl allocations inside tight loops.
 */
export function formatTimestampParts(tsMs, nowTs = Date.now()) {
  const ts = Number(tsMs);
  if (!Number.isFinite(ts) || ts <= 0) {
    return {
      dateLabel: '—',
      shortDateLabel: '—',
      timeLabel: '—',
      dateTimeLabel: '—',
      fullDateTimeLabel: '—',
      relativeLabel: '—',
      iso: '',
    };
  }
  const d = new Date(ts);
  const mon = SHORT_MONTHS[d.getMonth()];
  const day = d.getDate();
  const yr = d.getFullYear();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');

  const shortDateLabel = `${mon} ${day}`;
  const dateLabel = `${mon} ${day}, ${yr}`;
  const timeLabel = `${hh}:${mm}`;
  return {
    dateLabel,
    shortDateLabel,
    timeLabel,
    dateTimeLabel: `${shortDateLabel}, ${timeLabel}`,
    fullDateTimeLabel: `${dateLabel} · ${timeLabel}`,
    relativeLabel: formatRelativeAge(ts, nowTs),
    iso: d.toISOString(),
  };
}

function normalizeConfigChangesList(rawChanges) {
  if (!Array.isArray(rawChanges)) return [];
  const out = [];
  for (let i = 0; i < rawChanges.length && out.length < MAX_CONFIG_DIFF_ITEMS; i++) {
    const item = rawChanges[i];
    if (!item || typeof item !== 'object') continue;
    const field = String(item.field || '').replace(/[<>]/g, '').trim().slice(0, 64);
    const label = String(item.label || field).replace(/[<>]/g, '').trim().slice(0, 64);
    const catRaw = String(item.category || '').toLowerCase();
    const category = VALID_CONFIG_CATEGORIES.has(catRaw) ? catRaw : 'signals';
    const before = String(item.before ?? '—').replace(/[<>]/g, '').trim().slice(0, 80);
    const after = String(item.after ?? '—').replace(/[<>]/g, '').trim().slice(0, 80);
    if (!field || !label) continue;
    out.push({ field, label, category, before, after });
  }
  return out;
}

/**
 * Normalizes a raw API or localStorage lifecycle event ('promote' | 'demote' | 'config_change')
 * into a strict canonical shape.
 */
export function normalizePromotionEvent(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const action =
    raw.action === 'demote'
      ? 'demote'
      : raw.action === 'promote'
        ? 'promote'
        : raw.action === 'config_change'
          ? 'config_change'
          : null;
  if (!action) return null;

  const ts = Number(raw.timestamp ?? (raw.created_at ? Date.parse(raw.created_at) : NaN));
  if (!Number.isFinite(ts) || ts <= 0) return null;

  const strategyLabel = String(raw.strategy_label || raw.strategyLabel || 'Momentum Strategy').trim();
  const rawMode = String(raw.mode || 'paper').toLowerCase();
  const mode = rawMode === 'live' || rawMode === 'testnet' ? rawMode : 'paper';

  const prevRisk = Number(raw.prev_risk_pct_per_trade ?? raw.prevRiskPerTrade ?? 0);
  const nextRisk = Number(raw.next_risk_pct_per_trade ?? raw.nextRiskPerTrade ?? 0);
  const prevMax = Number(raw.prev_max_total_risk_pct ?? raw.prevMaxTotalRisk ?? 0);
  const nextMax = Number(raw.next_max_total_risk_pct ?? raw.nextMaxTotalRisk ?? 0);

  const changes = normalizeConfigChangesList(raw.changes);
  const rawCats = Array.isArray(raw.categories)
    ? raw.categories.map((c) => String(c || '').toLowerCase()).filter((c) => VALID_CONFIG_CATEGORIES.has(c))
    : [];
  const categories = Array.from(new Set(rawCats.length > 0 ? rawCats : changes.map((c) => c.category)));
  const editCount =
    action === 'config_change'
      ? Math.max(1, Math.min(100, Number(raw.edit_count ?? raw.editCount ?? 1) || 1))
      : 1;

  const m = raw.metrics && typeof raw.metrics === 'object' ? raw.metrics : {};
  const metrics = {
    netPnl: Number.isFinite(Number(m.net_pnl ?? m.netPnl)) ? Number(m.net_pnl ?? m.netPnl) : null,
    winRate: Number.isFinite(Number(m.win_rate ?? m.winRate)) ? Number(m.win_rate ?? m.winRate) : null,
    profitFactor: Number.isFinite(Number(m.profit_factor ?? m.profitFactor)) ? Number(m.profit_factor ?? m.profitFactor) : null,
    tradesCount: Number.isFinite(Number(m.trades_count ?? m.tradesCount)) ? Number(m.trades_count ?? m.tradesCount) : null,
    wins: Number.isFinite(Number(m.wins)) ? Number(m.wins) : null,
    losses: Number.isFinite(Number(m.losses)) ? Number(m.losses) : null,
    scratches: Number.isFinite(Number(m.scratches)) ? Number(m.scratches) : null,
    avgR:
      m.avg_r === null || m.avgR === null
        ? null
        : Number.isFinite(Number(m.avg_r ?? m.avgR))
          ? Number(m.avg_r ?? m.avgR)
          : null,
    grossProfit: Number.isFinite(Number(m.gross_profit ?? m.grossProfit)) ? Number(m.gross_profit ?? m.grossProfit) : null,
    grossLoss: Number.isFinite(Number(m.gross_loss ?? m.grossLoss)) ? Number(m.gross_loss ?? m.grossLoss) : null,
    rank: Number.isFinite(Number(m.rank)) ? Number(m.rank) : null,
  };

  const diffSummary =
    action === 'config_change'
      ? formatConfigDiffSummary(changes, 2)
      : '';

  return {
    id: String(raw.id || `${action === 'config_change' ? 'cfg' : 'promo'}-${ts}-${strategyLabel.toLowerCase().replace(/\s+/g, '_')}-${action}`),
    action,
    strategyLabel,
    mode,
    timestamp: ts,
    createdAt: raw.created_at || new Date(ts).toISOString(),
    multiplier: Number.isFinite(Number(raw.multiplier))
      ? Number(raw.multiplier)
      : action === 'demote'
        ? 0.5
        : action === 'config_change'
          ? 1
          : 2,
    prevRiskPerTrade: Number.isFinite(prevRisk) ? prevRisk : 0,
    nextRiskPerTrade: Number.isFinite(nextRisk) ? nextRisk : 0,
    prevMaxTotalRisk: Number.isFinite(prevMax) ? prevMax : 0,
    nextMaxTotalRisk: Number.isFinite(nextMax) ? nextMax : 0,
    prevConcurrentSlots: Number.isFinite(Number(raw.prev_concurrent_slots ?? raw.prevConcurrentSlots))
      ? Number(raw.prev_concurrent_slots ?? raw.prevConcurrentSlots)
      : null,
    nextConcurrentSlots: Number.isFinite(Number(raw.next_concurrent_slots ?? raw.nextConcurrentSlots))
      ? Number(raw.next_concurrent_slots ?? raw.nextConcurrentSlots)
      : null,
    pausedStrategy: Boolean(raw.paused_strategy ?? raw.pausedStrategy),
    appliedTargets: Array.isArray(raw.applied_targets ?? raw.appliedTargets)
      ? (raw.applied_targets ?? raw.appliedTargets).slice(0, 6).map(String)
      : [],
    source: String(raw.source || (action === 'config_change' ? 'config_modal' : 'history')),
    windowDays: Number.isFinite(Number(raw.window_days ?? raw.windowDays))
      ? Number(raw.window_days ?? raw.windowDays)
      : PAST_WEEK_WINDOW_DAYS,
    note: typeof raw.note === 'string' && raw.note.trim() ? raw.note.trim() : diffSummary,
    editCount,
    categories,
    changes,
    diffSummary,
    metrics,
  };
}

/**
 * Builds the compact wire payload sent to POST /session/promotion-events
 * immediately after a promotion (2x) or demotion (0.5x) succeeds.
 */
export function buildPromotionEventPayload({
  item,
  action = 'promote',
  riskPlan,
  mode = 'paper',
  appliedTargets = [],
  pauseStrategy = false,
  slAdjustment = null,
  slotPlan = null,
  tunePlan = null,
  sustainabilityOverride = false,
  source = 'history',
  windowDays = PAST_WEEK_WINDOW_DAYS,
  nowTs = Date.now(),
} = {}) {
  const isStandaloneTune = action === 'tune';
  const resolvedAction = isStandaloneTune ? 'config_change' : (action === 'demote' ? 'demote' : 'promote');
  const plan = riskPlan || (resolvedAction === 'demote' ? item?.demoteRiskPlan : item?.riskPlan) || {};
  const normMode = String(mode || 'paper').toLowerCase();
  const safeMode = normMode === 'live' || normMode === 'testnet' ? normMode : 'paper';
  const strategyLabel = String(item?.strategyLabel || 'Momentum Strategy').trim().slice(0, 100);

  const isOverride =
    (resolvedAction === 'promote' && item && !item.qualifiesForPromotion) ||
    (resolvedAction === 'demote' && item && item.qualifiesForPromotion);

  const resolvedWindowDays = Math.min(90, Math.max(1, Math.round(Number(windowDays) || PAST_WEEK_WINDOW_DAYS)));
  const noteParts = [];
  if (isStandaloneTune) {
    noteParts.push(`${resolvedWindowDays}D review tune`);
  } else if (isOverride) {
    noteParts.push('Manual override');
  } else if (resolvedAction === 'promote') {
    noteParts.push(`${resolvedWindowDays}D profitable leader`);
  } else {
    noteParts.push(`${resolvedWindowDays}D underperformer cut`);
  }

  if (sustainabilityOverride && resolvedAction === 'promote') {
    noteParts.push('Unsustainable metrics override');
  }

  const riskScaled = !isStandaloneTune && plan.scaleRiskPerTrade !== false && plan.nextRiskPerTrade !== plan.currentRiskPerTrade;
  const capacityScaled = !isStandaloneTune && plan.scaleCapacity !== false && plan.nextMaxTotalRisk !== plan.currentMaxTotalRisk;
  const hasSlotOrTune = Boolean(slotPlan?.hasChange || tunePlan?.hasChange);
  if (!isStandaloneTune) {
    if (plan.scaleRiskPerTrade === false && capacityScaled) {
      noteParts.push('Capacity only');
    } else if (riskScaled && plan.scaleCapacity === false) {
      noteParts.push('Risk/Trade only');
    } else if (plan.scaleRiskPerTrade === false && plan.scaleCapacity === false) {
      if (slAdjustment?.hasChange && !hasSlotOrTune && !(resolvedAction === 'demote' && pauseStrategy)) {
        noteParts.push('SL only');
      } else if (!slAdjustment?.hasChange && !hasSlotOrTune && resolvedAction === 'demote' && pauseStrategy) {
        noteParts.push('Pause only');
      } else if (hasSlotOrTune && !slAdjustment?.hasChange && !(resolvedAction === 'demote' && pauseStrategy)) {
        noteParts.push('Slots/Tunes only');
      }
    }
  }

  if (resolvedAction === 'demote' && pauseStrategy) noteParts.push('Strategy paused');
  if (slotPlan?.hasChange && slotPlan?.summary) {
    const cleanSlotNote = String(slotPlan.summary).replace(/[<>]/g, '').trim().slice(0, 80);
    if (cleanSlotNote) noteParts.push(cleanSlotNote);
  }
  if (slAdjustment?.hasChange && slAdjustment?.summary) {
    const cleanSlNote = String(slAdjustment.summary).replace(/[<>]/g, '').trim().slice(0, 96);
    if (cleanSlNote) {
      noteParts.push(
        slAdjustment.kind === 'lookback'
          ? `SL Lookback (${cleanSlNote})`
          : `SL ${slAdjustment.scale}× (${cleanSlNote})`
      );
    }
  }
  if (tunePlan?.hasChange && tunePlan?.summary) {
    const cleanTuneNote = String(tunePlan.summary).replace(/[<>]/g, '').trim().slice(0, 96);
    if (cleanTuneNote) noteParts.push(cleanTuneNote);
  }

  const safeNum = (v, fallback = undefined) => {
    const n = Number(v);
    return Number.isFinite(n) ? Number(n.toFixed(4)) : fallback;
  };

  const defaultMult = (isStandaloneTune || (plan.scaleRiskPerTrade === false && plan.scaleCapacity === false))
    ? 1
    : (resolvedAction === 'demote' ? 0.5 : 2);

  // Build structured before/after changes for standalone tunes AND bundled promote/demote edits
  // (e.g. Dynamic R:R Ratchet ladder updates, SL scale adjustments, or concurrent slot changes).
  const rawStructuredItems = [];
  if (Array.isArray(slotPlan?.changes)) rawStructuredItems.push(...slotPlan.changes);
  if (Array.isArray(slAdjustment?.changes)) {
    for (const ch of slAdjustment.changes) {
      rawStructuredItems.push({
        field: ch.field,
        label: ch.label,
        category: 'exit',
        before: ch.beforeText ?? String(ch.before ?? '—'),
        after: ch.afterText ?? String(ch.after ?? '—'),
      });
    }
  }
  if (Array.isArray(tunePlan?.changes)) rawStructuredItems.push(...tunePlan.changes);
  const structuredChanges = normalizeConfigChangesList(rawStructuredItems);
  const structuredCategories = Array.from(new Set(structuredChanges.map((c) => c.category)));

  return {
    action: resolvedAction,
    strategy_label: strategyLabel,
    mode: safeMode,
    timestamp: nowTs,
    multiplier: safeNum(isStandaloneTune ? 1 : plan.multiplier, defaultMult),
    prev_risk_pct_per_trade: safeNum(plan.currentRiskPerTrade, isStandaloneTune ? 0 : 0.5),
    next_risk_pct_per_trade: safeNum(isStandaloneTune ? plan.currentRiskPerTrade : plan.nextRiskPerTrade, isStandaloneTune ? 0 : 0.5),
    prev_max_total_risk_pct: safeNum(plan.currentMaxTotalRisk, isStandaloneTune ? 0 : 1),
    next_max_total_risk_pct: safeNum(isStandaloneTune ? plan.currentMaxTotalRisk : plan.nextMaxTotalRisk, isStandaloneTune ? 0 : 1),
    ...(Number.isFinite(Number(plan.currentConcurrentSlots)) ? { prev_concurrent_slots: Number(plan.currentConcurrentSlots) } : {}),
    ...(Number.isFinite(Number(plan.nextConcurrentSlots)) ? { next_concurrent_slots: Number(isStandaloneTune ? plan.currentConcurrentSlots : plan.nextConcurrentSlots) } : {}),
    paused_strategy: Boolean(resolvedAction === 'demote' && pauseStrategy),
    applied_targets: Array.isArray(appliedTargets)
      ? appliedTargets.filter(Boolean).slice(0, 6).map((t) => String(t).slice(0, 40))
      : [],
    source: source === 'presets_modal' || source === 'manual' ? source : 'history',
    window_days: resolvedWindowDays,
    note: noteParts.join(' · ').slice(0, 240),
    ...(structuredChanges.length > 0
      ? {
          edit_count: 1,
          categories: structuredCategories,
          changes: structuredChanges,
        }
      : {}),
    ...(item
      ? {
          metrics: {
            ...(safeNum(item.netPnl) !== undefined ? { net_pnl: safeNum(item.netPnl) } : {}),
            ...(safeNum(item.winRate) !== undefined ? { win_rate: safeNum(item.winRate) } : {}),
            ...(safeNum(item.profitFactor) !== undefined ? { profit_factor: safeNum(item.profitFactor) } : {}),
            ...(Number.isFinite(Number(item.tradesCount)) ? { trades_count: Number(item.tradesCount) } : {}),
            ...(Number.isFinite(Number(item.wins)) ? { wins: Number(item.wins) } : {}),
            ...(Number.isFinite(Number(item.losses)) ? { losses: Number(item.losses) } : {}),
            ...(Number.isFinite(Number(item.scratches)) ? { scratches: Number(item.scratches) } : {}),
            ...(item.avgR === null || safeNum(item.avgR) !== undefined
              ? { avg_r: item.avgR === null ? null : safeNum(item.avgR) }
              : {}),
            ...(safeNum(item.grossProfit) !== undefined ? { gross_profit: safeNum(item.grossProfit) } : {}),
            ...(safeNum(item.grossLoss) !== undefined ? { gross_loss: safeNum(item.grossLoss) } : {}),
            ...(Number.isFinite(Number(item.rank)) ? { rank: Number(item.rank) } : {}),
          },
        }
      : {}),
  };
}

/**
 * Coalesces rapid consecutive `config_change` events on the same (mode, strategyLabel)
 * within the 10-minute window (ascending chronological pass, O(E)).
 * Preserves original `before`, updates `after`, and prunes reverted fields.
 */
export function coalesceRapidConfigEvents(events = [], windowMs = CONFIG_DIFF_COALESCE_WINDOW_MS) {
  if (!Array.isArray(events) || events.length <= 1) return Array.isArray(events) ? events : [];
  const asc = [...events].sort((a, b) => a.timestamp - b.timestamp);
  const out = [];
  const lastConfigIdxByKey = new Map();

  for (let i = 0; i < asc.length; i++) {
    const ev = asc[i];
    if (ev.action !== 'config_change') {
      out.push(ev);
      continue;
    }
    const key = `${ev.mode}|${ev.strategyLabel.toLowerCase()}`;
    const prevIdx = lastConfigIdxByKey.get(key);
    if (prevIdx !== undefined) {
      const prev = out[prevIdx];
      // Do not coalesce across an intervening promote/demote of the same strategy
      let hasInterveningRiskEvent = false;
      for (let j = prevIdx + 1; j < out.length; j++) {
        const mid = out[j];
        if (
          mid.action !== 'config_change' &&
          mid.mode === ev.mode &&
          mid.strategyLabel.toLowerCase() === ev.strategyLabel.toLowerCase()
        ) {
          hasInterveningRiskEvent = true;
          break;
        }
      }
      if (!hasInterveningRiskEvent && ev.timestamp - prev.timestamp <= windowMs) {
        const merged = normalizePromotionEvent(coalesceConfigChangePair(prev, ev));
        if (merged) {
          out[prevIdx] = merged;
          continue;
        }
      }
    }
    lastConfigIdxByKey.set(key, out.length);
    out.push(ev);
  }

  return out;
}

/**
 * Deduplicates and merges server-authoritative events with local fallback events,
 * keeping result strictly bounded and sorted newest-first.
 */
export function mergePromotionEvents(
  serverEvents = [],
  localEvents = [],
  maxEvents = MAX_LOCAL_PROMOTION_EVENTS,
  { coalesce = true } = {}
) {
  const deduped = new Map();
  const serverConfigBuckets = [];

  const ingestServer = (raw) => {
    const norm = normalizePromotionEvent(raw);
    if (!norm) return;
    const semanticKey = `${norm.mode}|${norm.strategyLabel.toLowerCase()}|${norm.action}|${Math.round(norm.timestamp / 1000)}`;
    if (!deduped.has(semanticKey)) {
      deduped.set(semanticKey, norm);
      if (norm.action === 'config_change') {
        serverConfigBuckets.push(norm);
      }
    }
  };

  const ingestLocal = (raw) => {
    const norm = normalizePromotionEvent(raw);
    if (!norm) return;
    const semanticKey = `${norm.mode}|${norm.strategyLabel.toLowerCase()}|${norm.action}|${Math.round(norm.timestamp / 1000)}`;
    if (deduped.has(semanticKey)) return;

    // If the server already holds an authoritative coalesced config_change within the 10-min window,
    // drop the stale local optimistic entry rather than double-counting it.
    if (norm.action === 'config_change' && String(norm.id).startsWith('local-')) {
      const shadowedByServer = serverConfigBuckets.some(
        (srv) =>
          srv.mode === norm.mode &&
          srv.strategyLabel.toLowerCase() === norm.strategyLabel.toLowerCase() &&
          Math.abs(srv.timestamp - norm.timestamp) <= CONFIG_DIFF_COALESCE_WINDOW_MS
      );
      if (shadowedByServer) return;
    }

    deduped.set(semanticKey, norm);
  };

  (Array.isArray(serverEvents) ? serverEvents : []).forEach(ingestServer);
  (Array.isArray(localEvents) ? localEvents : []).forEach(ingestLocal);

  let combined = Array.from(deduped.values());
  if (coalesce && combined.length > 1) {
    combined = coalesceRapidConfigEvents(combined);
  }

  return combined
    .sort((a, b) => b.timestamp - a.timestamp)
    .slice(0, maxEvents);
}

export function readLocalPromotionEvents(storageKey = PROMOTION_EVENTS_STORAGE_KEY) {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map(normalizePromotionEvent).filter(Boolean) : [];
  } catch (_) {
    return [];
  }
}

export function writeLocalPromotionEvents(events = [], storageKey = PROMOTION_EVENTS_STORAGE_KEY) {
  if (typeof localStorage === 'undefined') return;
  try {
    const bounded = (Array.isArray(events) ? events : []).slice(0, MAX_LOCAL_PROMOTION_EVENTS);
    localStorage.setItem(storageKey, JSON.stringify(bounded));
  } catch (_) {
    // Ignore storage quota errors cleanly
  }
}

function resolveTradeStrategyLabel(t, sessionMap) {
  const session = sessionMap.get(t.sessionId || t.session_id);
  return (
    String(
      t.strategy_label ||
        t.strategyLabel ||
        t.strategy_config?.strategy_label ||
        session?.strategy_label ||
        session?.strategyLabel ||
        session?.config?.strategy_label ||
        'Momentum Strategy'
    ).trim() || 'Momentum Strategy'
  );
}

/**
 * Binary search: finds index of the latest event in `ascEvents` with `event.timestamp <= tradeTs`.
 * Returns -1 if the trade occurred before the first event.
 */
function findActiveEventIndex(ascEvents, tradeTs) {
  let lo = 0;
  let hi = ascEvents.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (ascEvents[mid].timestamp <= tradeTs) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

function createEmptyBucket() {
  return {
    firstTradeTs: Infinity,
    tradesCount: 0,
    wins: 0,
    losses: 0,
    scratches: 0,
    netPnl: 0,
    grossProfit: 0,
    grossLoss: 0,
    rrSum: 0,
    rrCount: 0,
  };
}

function accumulateTradeIntoBucket(bucket, pnl, rrVal, exitMs) {
  if (!bucket) return;
  if (exitMs < bucket.firstTradeTs) bucket.firstTradeTs = exitMs;
  bucket.tradesCount += 1;
  bucket.netPnl += pnl;
  if (pnl > 0) {
    bucket.wins += 1;
    bucket.grossProfit += pnl;
  } else if (pnl < 0) {
    bucket.losses += 1;
    bucket.grossLoss += Math.abs(pnl);
  } else {
    bucket.scratches += 1;
  }
  if (Number.isFinite(rrVal)) {
    bucket.rrSum += rrVal;
    bucket.rrCount += 1;
  }
}

export function formatTradesPerDay(rate) {
  if (rate == null || rate === '') return '—';
  const n = Number(rate);
  if (!Number.isFinite(n) || n < 0) return '—';
  if (n === 0) return '0/d';
  if (n >= 10) return `${n.toFixed(0)}/d`;
  return `${n.toFixed(1)}/d`;
}

export function computeTradeRateComparison(priorTradesPerDay, postTradesPerDay) {
  if (priorTradesPerDay == null || priorTradesPerDay === '' || postTradesPerDay == null || postTradesPerDay === '') {
    return {
      delta: null,
      deltaPct: null,
      direction: null,
      label: null,
      shortLabel: null,
    };
  }
  const prior = Number(priorTradesPerDay);
  const post = Number(postTradesPerDay);
  if (!Number.isFinite(prior) || !Number.isFinite(post)) {
    return {
      delta: null,
      deltaPct: null,
      direction: null,
      label: null,
      shortLabel: null,
    };
  }

  const delta = post - prior;
  if (prior <= 0) {
    if (post > 0) {
      return {
        delta,
        deltaPct: null,
        direction: 'increased',
        label: 'Increased',
        shortLabel: '↑ Active',
      };
    }
    return {
      delta: 0,
      deltaPct: 0,
      direction: 'steady',
      label: 'Steady',
      shortLabel: '≈ Steady',
    };
  }

  const deltaPct = ((post - prior) / prior) * 100;
  const absPct = Math.round(Math.abs(deltaPct));
  if (deltaPct >= 5) {
    return {
      delta,
      deltaPct,
      direction: 'increased',
      label: `Increased +${absPct}%`,
      shortLabel: `↑ +${absPct}%`,
    };
  }
  if (deltaPct <= -5) {
    return {
      delta,
      deltaPct,
      direction: 'reduced',
      label: `Reduced -${absPct}%`,
      shortLabel: `↓ -${absPct}%`,
    };
  }
  return {
    delta,
    deltaPct,
    direction: 'steady',
    label: 'Steady',
    shortLabel: '≈ Steady',
  };
}

function finalizeBucketOutcome(bucket, durationMs) {
  const tradesCount = bucket?.tradesCount || 0;
  const wins = bucket?.wins || 0;
  const losses = bucket?.losses || 0;
  const scratches = bucket?.scratches || 0;
  const netPnl = bucket?.netPnl || 0;
  const winRate = tradesCount > 0 ? (wins / tradesCount) * 100 : null;
  const profitFactor =
    bucket && bucket.grossLoss > 0
      ? bucket.grossProfit / bucket.grossLoss
      : bucket && bucket.grossProfit > 0
        ? 99.99
        : null;
  const avgR = bucket && bucket.rrCount > 0 ? bucket.rrSum / bucket.rrCount : null;
  const durDays = Number.isFinite(durationMs) && durationMs > 0 ? durationMs / MS_DAY : 0;
  const effectiveDays = Math.max(durDays, 1 / 24);
  const pnlPerDay = tradesCount > 0 ? netPnl / effectiveDays : null;
  const tradesPerDay =
    tradesCount > 0 && Number.isFinite(durationMs) && durationMs > 0
      ? tradesCount / effectiveDays
      : tradesCount === 0 && Number.isFinite(durationMs) && durationMs >= 3600_000
        ? 0
        : null;

  return {
    tradesCount,
    wins,
    losses,
    scratches,
    netPnl,
    winRate,
    profitFactor,
    avgR,
    pnlPerDay,
    tradesPerDay,
    durationMs: Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : null,
    durationLabel: Number.isFinite(durationMs) && durationMs >= 0 ? formatDurationCompact(durationMs) : null,
  };
}

/**
 * Single-pass O(E log E + T log E_s) unified Strategy Evolution timeline model builder.
 * Computes:
 *  - Exact dwell/hold duration for every promotion, demotion, and config-change epoch
 *  - Both `priorOutcome` (Before epoch) and `postOutcome` (After epoch) + WR / PF / Avg R / Pace deltas
 *  - Proportional stage dwell-time bars per strategy (pure CSS/flex ready)
 *  - High-level KPI summary strip stats including config edit counts
 */
export function buildPromotionTimelineModel({
  events = [],
  trades = [],
  sessions = [],
  mode = 'all',
  actionFilter = 'all',
  strategyFilter = 'all',
  nowTs = Date.now(),
} = {}) {
  const modeFilter = mode && mode !== 'all' ? String(mode).toLowerCase() : null;
  const safeTrades = Array.isArray(trades) ? trades : [];
  const safeSessions = Array.isArray(sessions) ? sessions : [];

  const sessionMap = new Map();
  for (let i = 0; i < safeSessions.length; i++) {
    const s = safeSessions[i];
    if (s?.id) sessionMap.set(s.id, s);
  }

  // 1. Normalize, coalesce & filter events by trading mode
  const normalizedAll = mergePromotionEvents(events, [], 500).filter(
    (e) => !modeFilter || e.mode === modeFilter
  );

  // Group events per strategy in ascending chronological order for interval math
  const byStrategyAsc = new Map();
  const strategyDisplayNames = new Map();
  for (let i = normalizedAll.length - 1; i >= 0; i--) {
    const ev = normalizedAll[i];
    const key = ev.strategyLabel.toLowerCase();
    if (!byStrategyAsc.has(key)) {
      byStrategyAsc.set(key, []);
      strategyDisplayNames.set(key, ev.strategyLabel);
    }
    byStrategyAsc.get(key).push(ev);
  }

  // 2. Pre-allocate per-event post-change performance accumulators + pre-first-event baseline bucket
  const postBuckets = new Map(); // event.id -> bucket
  const preBuckets = new Map(); // strategyKey -> bucket
  for (const [key, ascList] of byStrategyAsc.entries()) {
    preBuckets.set(key, createEmptyBucket());
    for (let i = 0; i < ascList.length; i++) {
      postBuckets.set(ascList[i].id, createEmptyBucket());
    }
  }

  // 3. Single linear scan over closed trades to attribute realized before/after performance
  if (byStrategyAsc.size > 0 && safeTrades.length > 0) {
    for (let i = 0; i < safeTrades.length; i++) {
      const t = safeTrades[i];
      if (!isClosedValidTrade(t, modeFilter)) continue;
      const exitMs = getTradeExitMs(t);
      if (!exitMs) continue;

      const label = resolveTradeStrategyLabel(t, sessionMap);
      const key = label.toLowerCase();
      const ascList = byStrategyAsc.get(key);
      if (!ascList || ascList.length === 0) continue;

      const pnl = Number(t.pnl || 0);
      if (!Number.isFinite(pnl)) continue;

      const rrVal = Number(t.exit_rr ?? t.rr);
      const pre = preBuckets.get(key);
      if (pre && exitMs < pre.firstTradeTs) {
        pre.firstTradeTs = exitMs;
      }

      const evIdx = findActiveEventIndex(ascList, exitMs);
      if (evIdx === -1) {
        accumulateTradeIntoBucket(pre, pnl, rrVal, exitMs);
        continue;
      }

      accumulateTradeIntoBucket(postBuckets.get(ascList[evIdx].id), pnl, rrVal, exitMs);
    }
  }

  // 4. Enrich every event with exact dwell duration, before/after outcomes, deltas & segments
  const enrichedAll = [];
  const strategyTimelines = new Map();

  let cadenceSumMs = 0;
  let cadenceCount = 0;
  let longestTierMs = 0;
  let longestTierStrategy = null;

  for (const [key, ascList] of byStrategyAsc.entries()) {
    const pre = preBuckets.get(key);
    const firstEvent = ascList[0];
    const baselineStartMs =
      pre && Number.isFinite(pre.firstTradeTs) && pre.firstTradeTs < firstEvent.timestamp
        ? pre.firstTradeTs
        : null;

    const firstRiskEvent = ascList.find((e) => e.prevRiskPerTrade > 0) || firstEvent;
    const initialRisk = firstRiskEvent.prevRiskPerTrade > 0 ? firstRiskEvent.prevRiskPerTrade : null;
    const segments = [];

    if (baselineStartMs !== null) {
      const baseDurMs = Math.max(0, firstEvent.timestamp - baselineStartMs);
      const baseEffDays = Math.max(baseDurMs / MS_DAY, 1 / 24);
      segments.push({
        id: `baseline-${key}`,
        kind: 'baseline',
        eventId: null,
        label: 'Initial Setup',
        riskLabel:
          firstRiskEvent.prevRiskPerTrade > 0
            ? `${formatRiskPct(firstRiskEvent.prevRiskPerTrade)}/${formatRiskPct(firstRiskEvent.prevMaxTotalRisk)}`
            : 'Baseline',
        startMs: baselineStartMs,
        endMs: firstEvent.timestamp,
        durationMs: baseDurMs,
        durationLabel: formatDurationCompact(baseDurMs),
        tradesCount: pre.tradesCount,
        tradesPerDay: pre.tradesCount > 0 && baseDurMs > 0 ? pre.tradesCount / baseEffDays : null,
        netPnl: pre.netPnl,
        isCurrent: false,
      });
    }

    let lastKnownRisk = firstRiskEvent.prevRiskPerTrade || 0;
    let lastKnownMaxRisk = firstRiskEvent.prevMaxTotalRisk || 0;

    for (let i = 0; i < ascList.length; i++) {
      const ev = ascList[i];
      const prevEv = i > 0 ? ascList[i - 1] : null;
      const nextEv = i + 1 < ascList.length ? ascList[i + 1] : null;

      if (ev.nextRiskPerTrade > 0) lastKnownRisk = ev.nextRiskPerTrade;
      if (ev.nextMaxTotalRisk > 0) lastKnownMaxRisk = ev.nextMaxTotalRisk;

      const tierStartMs = ev.timestamp;
      const tierEndMs = nextEv ? nextEv.timestamp : Math.max(nowTs, ev.timestamp);
      const isCurrentTier = !nextEv;
      const tierDurationMs = Math.max(0, tierEndMs - tierStartMs);
      const tierDays = tierDurationMs / MS_DAY;

      const prevTierDurationMs = prevEv
        ? Math.max(0, ev.timestamp - prevEv.timestamp)
        : baselineStartMs !== null
          ? Math.max(0, ev.timestamp - baselineStartMs)
          : null;

      if (prevEv && prevTierDurationMs !== null) {
        cadenceSumMs += prevTierDurationMs;
        cadenceCount += 1;
      }

      if (tierDurationMs > longestTierMs) {
        longestTierMs = tierDurationMs;
        longestTierStrategy = ev.strategyLabel;
      }

      const rawPostBucket = postBuckets.get(ev.id);
      const rawPriorBucket = prevEv ? postBuckets.get(prevEv.id) : pre;

      const postOutcome = finalizeBucketOutcome(rawPostBucket, tierDurationMs);
      const priorOutcome = finalizeBucketOutcome(rawPriorBucket, prevTierDurationMs);

      const rateComp = computeTradeRateComparison(priorOutcome.tradesPerDay, postOutcome.tradesPerDay);

      const deltas = {
        winRateDelta:
          postOutcome.winRate !== null && priorOutcome.winRate !== null
            ? postOutcome.winRate - priorOutcome.winRate
            : null,
        pfDelta:
          postOutcome.profitFactor !== null &&
          priorOutcome.profitFactor !== null &&
          postOutcome.profitFactor < 99 &&
          priorOutcome.profitFactor < 99
            ? postOutcome.profitFactor - priorOutcome.profitFactor
            : null,
        avgRDelta:
          postOutcome.avgR !== null && priorOutcome.avgR !== null
            ? postOutcome.avgR - priorOutcome.avgR
            : null,
        pnlPerDayDelta:
          postOutcome.pnlPerDay !== null && priorOutcome.pnlPerDay !== null
            ? postOutcome.pnlPerDay - priorOutcome.pnlPerDay
            : null,
        tradeRateDelta: rateComp.delta,
        tradeRateDeltaPct: rateComp.deltaPct,
        tradeRateDirection: rateComp.direction,
        tradeRateLabel: rateComp.label,
        tradeRateShortLabel: rateComp.shortLabel,
      };

      const cumulativeScale =
        initialRisk && ev.nextRiskPerTrade > 0
          ? Number((ev.nextRiskPerTrade / initialRisk).toFixed(2))
          : ev.multiplier;

      const tsParts = formatTimestampParts(ev.timestamp, nowTs);
      const endParts = isCurrentTier ? null : formatTimestampParts(tierEndMs, nowTs);

      const enriched = {
        ...ev,
        stepIndex: i + 1,
        totalStrategySteps: ascList.length,
        tierStartMs,
        tierEndMs,
        isCurrentTier,
        tierDurationMs,
        tierDays,
        tierDurationLabel: formatDurationCompact(tierDurationMs),
        prevTierDurationMs,
        prevTierDurationLabel: prevTierDurationMs !== null ? formatDurationCompact(prevTierDurationMs) : null,
        cumulativeScale,
        timestampParts: tsParts,
        tierEndParts: endParts,
        priorOutcome,
        postOutcome,
        deltas,
      };

      enrichedAll.push(enriched);

      const segLabel =
        ev.action === 'promote'
          ? `Promoted #${i + 1}`
          : ev.action === 'demote'
            ? `Demoted #${i + 1}`
            : `Config Edit #${i + 1}`;
      const segRiskLabel =
        ev.action === 'config_change'
          ? ev.changes.length === 1
            ? `${ev.changes[0].label}`
            : `${ev.changes.length} param${ev.changes.length === 1 ? '' : 's'}`
          : `${formatRiskPct(ev.nextRiskPerTrade)}/${formatRiskPct(ev.nextMaxTotalRisk)}`;

      segments.push({
        id: ev.id,
        kind: ev.action, // 'promote' | 'demote' | 'config_change'
        eventId: ev.id,
        label: segLabel,
        riskLabel: segRiskLabel,
        diffSummary: ev.diffSummary || '',
        startMs: tierStartMs,
        endMs: tierEndMs,
        durationMs: tierDurationMs,
        durationLabel: formatDurationCompact(tierDurationMs),
        tradesCount: postOutcome.tradesCount,
        tradesPerDay: postOutcome.tradesPerDay,
        netPnl: postOutcome.netPnl,
        isCurrent: isCurrentTier,
      });
    }

    const spanStartMs = segments[0]?.startMs ?? firstEvent.timestamp;
    const spanEndMs = segments[segments.length - 1]?.endMs ?? nowTs;
    const totalSpanMs = Math.max(1, spanEndMs - spanStartMs);

    const segmentsWithPct = segments.map((seg) => ({
      ...seg,
      sharePct: Math.max(0, Math.min(100, (seg.durationMs / totalSpanMs) * 100)),
    }));

    strategyTimelines.set(key, {
      strategyKey: key,
      strategyLabel: strategyDisplayNames.get(key) || firstEvent.strategyLabel,
      startMs: spanStartMs,
      endMs: spanEndMs,
      totalSpanMs,
      totalSpanLabel: formatDurationCompact(totalSpanMs),
      startParts: formatTimestampParts(spanStartMs, nowTs),
      endParts: formatTimestampParts(spanEndMs, nowTs),
      changeCount: ascList.length,
      currentRiskLabel:
        lastKnownRisk > 0
          ? `${formatRiskPct(lastKnownRisk)} / ${formatRiskPct(lastKnownMaxRisk)}`
          : 'Active Config',
      segments: segmentsWithPct,
    });
  }

  // Sort enriched events newest-first for timeline display
  enrichedAll.sort((a, b) => b.timestamp - a.timestamp);

  // Distinct strategy options sorted by most recent change first
  const strategyOptions = [];
  const seenKeys = new Set();
  for (let i = 0; i < enrichedAll.length; i++) {
    const key = enrichedAll[i].strategyLabel.toLowerCase();
    if (!seenKeys.has(key)) {
      seenKeys.add(key);
      strategyOptions.push({
        key,
        label: enrichedAll[i].strategyLabel,
        count: byStrategyAsc.get(key)?.length || 0,
      });
    }
  }

  // Apply UI filters (strategyFilter + actionFilter)
  const normStrategyFilter = strategyFilter && strategyFilter !== 'all' ? String(strategyFilter).toLowerCase() : null;
  const normActionFilter =
    actionFilter === 'promote' || actionFilter === 'demote' || actionFilter === 'config_change'
      ? actionFilter
      : null;

  const filteredEvents = enrichedAll.filter((ev) => {
    if (normStrategyFilter && ev.strategyLabel.toLowerCase() !== normStrategyFilter) return false;
    if (normActionFilter && ev.action !== normActionFilter) return false;
    return true;
  });

  // Compute summary metrics over the scoped set (respecting strategyFilter if selected, all actions)
  const scopedEvents = normStrategyFilter
    ? enrichedAll.filter((ev) => ev.strategyLabel.toLowerCase() === normStrategyFilter)
    : enrichedAll;

  let promotionsCount = 0;
  let demotionsCount = 0;
  let configChangesCount = 0;
  let totalPostChangePnl = 0;
  let totalPostChangeTrades = 0;
  let totalPostChangeWins = 0;
  for (let i = 0; i < scopedEvents.length; i++) {
    const ev = scopedEvents[i];
    if (ev.action === 'promote') promotionsCount += 1;
    else if (ev.action === 'demote') demotionsCount += 1;
    else configChangesCount += 1;
    totalPostChangePnl += ev.postOutcome.netPnl;
    totalPostChangeTrades += ev.postOutcome.tradesCount;
    totalPostChangeWins += ev.postOutcome.wins;
  }

  const latestEvent = scopedEvents[0] || null;
  const activeStrategyKey = normStrategyFilter || (latestEvent ? latestEvent.strategyLabel.toLowerCase() : null);
  const activeStrategyTimeline = activeStrategyKey ? strategyTimelines.get(activeStrategyKey) || null : null;

  return {
    events: filteredEvents,
    allEventsCount: enrichedAll.length,
    strategyOptions,
    activeStrategyTimeline,
    strategyTimelines,
    summary: {
      totalChanges: scopedEvents.length,
      promotionsCount,
      demotionsCount,
      configChangesCount,
      distinctStrategies: strategyOptions.length,
      lastChangeTs: latestEvent?.timestamp || null,
      lastChangeAgeLabel: latestEvent ? formatRelativeAge(latestEvent.timestamp, nowTs) : null,
      activeTierDurationMs: latestEvent?.tierDurationMs ?? null,
      activeTierDurationLabel: latestEvent ? latestEvent.tierDurationLabel : null,
      activeTierStrategy: latestEvent?.strategyLabel || null,
      avgCadenceMs: cadenceCount > 0 ? Math.round(cadenceSumMs / cadenceCount) : null,
      avgCadenceLabel: cadenceCount > 0 ? formatDurationCompact(cadenceSumMs / cadenceCount) : null,
      longestTierMs: longestTierMs > 0 ? longestTierMs : null,
      longestTierLabel: longestTierMs > 0 ? formatDurationCompact(longestTierMs) : null,
      longestTierStrategy,
      totalPostChangePnl,
      totalPostChangeTrades,
      postChangeWinRate: totalPostChangeTrades > 0 ? (totalPostChangeWins / totalPostChangeTrades) * 100 : null,
    },
  };
}

/**
 * Binary-search + linear interpolation mapper from lifecycle events ('promote' | 'demote' | 'config_change')
 * onto a downsampled EquityCurve points array (`[{ x, y, pnl, ts }]`).
 * Runs in O(M log P) with zero extra array allocations per mousemove.
 */
export function mapPromotionEventsToEquityCurve(points = [], events = [], nowTs = Date.now()) {
  if (!Array.isArray(points) || points.length < 2 || !Array.isArray(events) || events.length === 0) {
    return [];
  }

  const validPts = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const ts = Number(p?.ts);
    if (p && Number.isFinite(ts) && ts > 0 && Number.isFinite(p.x) && Number.isFinite(p.y)) {
      validPts.push({ x: p.x, y: p.y, pnl: Number(p.pnl) || 0, ts });
    }
  }
  if (validPts.length < 2) return [];

  const minTs = validPts[0].ts;
  const maxTs = validPts[validPts.length - 1].ts;
  const rightGraceTs = Math.max(maxTs, nowTs);

  const locateTs = (targetTs) => {
    if (targetTs <= minTs) {
      return { x: validPts[0].x, y: validPts[0].y, pnl: validPts[0].pnl };
    }
    if (targetTs >= maxTs) {
      const last = validPts[validPts.length - 1];
      return { x: last.x, y: last.y, pnl: last.pnl };
    }
    let lo = 0;
    let hi = validPts.length - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (validPts[mid].ts <= targetTs) lo = mid;
      else hi = mid;
    }
    const p0 = validPts[lo];
    const p1 = validPts[hi];
    const denom = Math.max(1, p1.ts - p0.ts);
    const ratio = Math.max(0, Math.min(1, (targetTs - p0.ts) / denom));
    return {
      x: p0.x + (p1.x - p0.x) * ratio,
      y: p0.y + (p1.y - p0.y) * ratio,
      pnl: p0.pnl + (p1.pnl - p0.pnl) * ratio,
    };
  };

  // Normalize, coalesce & sort ascending to derive exact epoch end timestamp per strategy
  const normalized = mergePromotionEvents(events, [], 200).reverse();
  const nextTsById = new Map();
  const lastSeenByStrategy = new Map();
  for (let i = normalized.length - 1; i >= 0; i--) {
    const ev = normalized[i];
    const key = ev.strategyLabel.toLowerCase();
    const nextTs = lastSeenByStrategy.get(key) ?? rightGraceTs;
    nextTsById.set(ev.id, nextTs);
    lastSeenByStrategy.set(key, ev.timestamp);
  }

  const markers = [];
  for (let i = 0; i < normalized.length; i++) {
    const ev = normalized[i];
    if (ev.timestamp < minTs || ev.timestamp > rightGraceTs) continue;
    const pos = locateTs(ev.timestamp);
    const tierEndTs = nextTsById.get(ev.id) ?? rightGraceTs;
    const endPos = locateTs(Math.min(tierEndTs, maxTs));
    const isCurrentTier = tierEndTs >= rightGraceTs;
    const durationMs = Math.max(0, (isCurrentTier ? Math.max(nowTs, ev.timestamp) : tierEndTs) - ev.timestamp);
    const tsParts = formatTimestampParts(ev.timestamp, nowTs);
    const isConfig = ev.action === 'config_change';

    markers.push({
      id: ev.id,
      event: ev,
      action: ev.action,
      strategyLabel: ev.strategyLabel,
      timestamp: ev.timestamp,
      x: pos.x,
      y: pos.y,
      curvePnl: pos.pnl,
      endX: Math.max(pos.x, endPos.x),
      isCurrentTier,
      durationMs,
      durationLabel: formatDurationCompact(durationMs),
      timestampParts: tsParts,
      riskStepLabel: isConfig
        ? ''
        : `${formatRiskPct(ev.prevRiskPerTrade)}→${formatRiskPct(ev.nextRiskPerTrade)}`,
      capStepLabel: isConfig
        ? ''
        : `${formatRiskPct(ev.prevMaxTotalRisk)}→${formatRiskPct(ev.nextMaxTotalRisk)}`,
      changes: ev.changes || [],
      categories: ev.categories || [],
      editCount: ev.editCount || 1,
      diffSummary: isConfig ? ev.diffSummary || ev.note || 'Config updated' : '',
    });
  }

  return markers;
}

/**
 * Single-pass O(M) anti-overlap marker clustering for the Overall PnL chart.
 * Adjacent markers within `thresholdPct` horizontal percentage points merge into
 * a single numbered cluster pin while preserving access to every underlying event.
 */
export function clusterEquityCurveMarkers(markers = [], thresholdPct = 2.6) {
  if (!Array.isArray(markers) || markers.length === 0) return [];
  const sorted = [...markers].sort((a, b) => a.x - b.x || a.timestamp - b.timestamp);
  const clusters = [];

  let group = [sorted[0]];
  let anchorX = sorted[0].x;

  const flush = (items) => {
    if (items.length === 1) {
      const m = items[0];
      clusters.push({
        id: m.id,
        isCluster: false,
        count: 1,
        x: m.x,
        y: m.y,
        items,
        primary: m,
      });
      return;
    }
    let sumX = 0;
    let sumY = 0;
    for (let i = 0; i < items.length; i++) {
      sumX += items[i].x;
      sumY += items[i].y;
    }
    const primary = items[items.length - 1]; // latest event in cluster
    clusters.push({
      id: `cluster-${items.map((m) => m.id).join('|')}`,
      isCluster: true,
      count: items.length,
      x: sumX / items.length,
      y: sumY / items.length,
      items,
      primary,
    });
  };

  for (let i = 1; i < sorted.length; i++) {
    const m = sorted[i];
    if (m.x - anchorX <= thresholdPct) {
      group.push(m);
    } else {
      flush(group);
      group = [m];
      anchorX = m.x;
    }
  }
  flush(group);

  return clusters;
}
