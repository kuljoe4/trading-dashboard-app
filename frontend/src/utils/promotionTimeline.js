import { isClosedValidTrade, getTradeExitMs } from './periodicPerformance.js';
import { formatRiskPct, PAST_WEEK_WINDOW_DAYS } from './strategyPromotion.js';

export const PROMOTION_EVENTS_STORAGE_KEY = 'momentum_promotion_events_v1';
export const MAX_LOCAL_PROMOTION_EVENTS = 200;

const MS_MINUTE = 60 * 1000;
const MS_HOUR = 60 * MS_MINUTE;
const MS_DAY = 24 * MS_HOUR;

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
    return days >= 10 ? `${days.toFixed(1)}d` : `${days.toFixed(1)}d`;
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

/**
 * Normalizes a raw API or localStorage promotion/demotion event into a strict canonical shape.
 */
export function normalizePromotionEvent(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const action = raw.action === 'demote' ? 'demote' : raw.action === 'promote' ? 'promote' : null;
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

  const m = raw.metrics && typeof raw.metrics === 'object' ? raw.metrics : {};
  const metrics = {
    netPnl: Number.isFinite(Number(m.net_pnl ?? m.netPnl)) ? Number(m.net_pnl ?? m.netPnl) : null,
    winRate: Number.isFinite(Number(m.win_rate ?? m.winRate)) ? Number(m.win_rate ?? m.winRate) : null,
    profitFactor: Number.isFinite(Number(m.profit_factor ?? m.profitFactor)) ? Number(m.profit_factor ?? m.profitFactor) : null,
    tradesCount: Number.isFinite(Number(m.trades_count ?? m.tradesCount)) ? Number(m.trades_count ?? m.tradesCount) : null,
    wins: Number.isFinite(Number(m.wins)) ? Number(m.wins) : null,
    losses: Number.isFinite(Number(m.losses)) ? Number(m.losses) : null,
    scratches: Number.isFinite(Number(m.scratches)) ? Number(m.scratches) : null,
    avgR: (m.avg_r === null || m.avgR === null)
      ? null
      : (Number.isFinite(Number(m.avg_r ?? m.avgR)) ? Number(m.avg_r ?? m.avgR) : null),
    grossProfit: Number.isFinite(Number(m.gross_profit ?? m.grossProfit)) ? Number(m.gross_profit ?? m.grossProfit) : null,
    grossLoss: Number.isFinite(Number(m.gross_loss ?? m.grossLoss)) ? Number(m.gross_loss ?? m.grossLoss) : null,
    rank: Number.isFinite(Number(m.rank)) ? Number(m.rank) : null,
  };

  return {
    id: String(raw.id || `promo-${ts}-${strategyLabel.toLowerCase().replace(/\s+/g, '_')}-${action}`),
    action,
    strategyLabel,
    mode,
    timestamp: ts,
    createdAt: raw.created_at || new Date(ts).toISOString(),
    multiplier: Number.isFinite(Number(raw.multiplier)) ? Number(raw.multiplier) : (action === 'demote' ? 0.5 : 2),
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
    source: String(raw.source || 'history'),
    windowDays: Number.isFinite(Number(raw.window_days ?? raw.windowDays))
      ? Number(raw.window_days ?? raw.windowDays)
      : PAST_WEEK_WINDOW_DAYS,
    note: typeof raw.note === 'string' && raw.note.trim() ? raw.note.trim() : '',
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
  source = 'history',
  windowDays = PAST_WEEK_WINDOW_DAYS,
  nowTs = Date.now(),
} = {}) {
  const resolvedAction = action === 'demote' ? 'demote' : 'promote';
  const plan = riskPlan || (resolvedAction === 'demote' ? item?.demoteRiskPlan : item?.riskPlan) || {};
  const normMode = String(mode || 'paper').toLowerCase();
  const safeMode = normMode === 'live' || normMode === 'testnet' ? normMode : 'paper';
  const strategyLabel = String(item?.strategyLabel || 'Momentum Strategy').trim().slice(0, 100);

  const isOverride =
    (resolvedAction === 'promote' && item && !item.qualifiesForPromotion) ||
    (resolvedAction === 'demote' && item && item.qualifiesForPromotion);

  const noteParts = [];
  if (isOverride) noteParts.push('Manual override');
  else if (resolvedAction === 'promote') noteParts.push('7D profitable leader');
  else noteParts.push('7D underperformer cut');
  if (resolvedAction === 'demote' && pauseStrategy) noteParts.push('Strategy paused');

  const safeNum = (v, fallback = undefined) => {
    const n = Number(v);
    return Number.isFinite(n) ? Number(n.toFixed(4)) : fallback;
  };

  return {
    action: resolvedAction,
    strategy_label: strategyLabel,
    mode: safeMode,
    timestamp: nowTs,
    multiplier: safeNum(plan.multiplier, resolvedAction === 'demote' ? 0.5 : 2),
    prev_risk_pct_per_trade: safeNum(plan.currentRiskPerTrade, 0.5),
    next_risk_pct_per_trade: safeNum(plan.nextRiskPerTrade, 0.5),
    prev_max_total_risk_pct: safeNum(plan.currentMaxTotalRisk, 1),
    next_max_total_risk_pct: safeNum(plan.nextMaxTotalRisk, 1),
    ...(Number.isFinite(Number(plan.currentConcurrentSlots)) ? { prev_concurrent_slots: Number(plan.currentConcurrentSlots) } : {}),
    ...(Number.isFinite(Number(plan.nextConcurrentSlots)) ? { next_concurrent_slots: Number(plan.nextConcurrentSlots) } : {}),
    paused_strategy: Boolean(resolvedAction === 'demote' && pauseStrategy),
    applied_targets: Array.isArray(appliedTargets)
      ? appliedTargets.filter(Boolean).slice(0, 6).map((t) => String(t).slice(0, 40))
      : [],
    source: source === 'presets_modal' || source === 'manual' ? source : 'history',
    window_days: Number(windowDays) || PAST_WEEK_WINDOW_DAYS,
    note: noteParts.join(' · ').slice(0, 240),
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
 * Deduplicates and merges server-authoritative events with local fallback events,
 * keeping result strictly bounded and sorted newest-first.
 */
export function mergePromotionEvents(serverEvents = [], localEvents = [], maxEvents = MAX_LOCAL_PROMOTION_EVENTS) {
  const deduped = new Map();
  const ingest = (raw) => {
    const norm = normalizePromotionEvent(raw);
    if (!norm) return;
    // Key by semantic event identity (rounded to 1s window) so optimistic local + saved server entry coalesce
    const semanticKey = `${norm.mode}|${norm.strategyLabel.toLowerCase()}|${norm.action}|${Math.round(norm.timestamp / 1000)}`;
    if (!deduped.has(semanticKey)) {
      deduped.set(semanticKey, norm);
    }
  };
  (Array.isArray(serverEvents) ? serverEvents : []).forEach(ingest);
  (Array.isArray(localEvents) ? localEvents : []).forEach(ingest);

  return Array.from(deduped.values())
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
  return String(
    t.strategy_label ||
    t.strategyLabel ||
    t.strategy_config?.strategy_label ||
    session?.strategy_label ||
    session?.strategyLabel ||
    session?.config?.strategy_label ||
    'Momentum Strategy'
  ).trim() || 'Momentum Strategy';
}

/**
 * Binary search: finds index of the latest event in `ascEvents` with `event.timestamp <= tradeTs`.
 * Returns -1 if the trade occurred before the first promotion/demotion event.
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

/**
 * Single-pass O(E log E + T log E_s) timeline model builder.
 * Computes:
 *  - Exact dwell/hold duration for every promotion & demotion tier (in ms and days/hours)
 *  - Previous interval gap (time spent in the prior tier before this change)
 *  - Post-change realized performance (trades, win rate, PF, Net P&L, Avg R, P&L/day) during each tier window
 *  - Proportional stage dwell-time bars per strategy (pure CSS/flex ready)
 *  - High-level KPI summary strip stats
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

  // 1. Normalize & filter events by trading mode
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

  // 2. Pre-allocate per-event post-change performance accumulators + earliest trade timestamp per strategy
  const postBuckets = new Map(); // event.id -> stats bucket
  const preBuckets = new Map(); // strategyKey -> { firstTradeTs, tradesCount, wins, losses, netPnl }
  for (const [key, ascList] of byStrategyAsc.entries()) {
    preBuckets.set(key, { firstTradeTs: Infinity, tradesCount: 0, wins: 0, losses: 0, netPnl: 0 });
    for (let i = 0; i < ascList.length; i++) {
      postBuckets.set(ascList[i].id, {
        tradesCount: 0,
        wins: 0,
        losses: 0,
        scratches: 0,
        netPnl: 0,
        grossProfit: 0,
        grossLoss: 0,
        rrSum: 0,
        rrCount: 0,
      });
    }
  }

  // 3. Single linear scan over closed trades to attribute realized post-change performance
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

      const pre = preBuckets.get(key);
      if (pre && exitMs < pre.firstTradeTs) {
        pre.firstTradeTs = exitMs;
      }

      const evIdx = findActiveEventIndex(ascList, exitMs);
      if (evIdx === -1) {
        if (pre) {
          pre.tradesCount += 1;
          pre.netPnl += pnl;
          if (pnl > 0) pre.wins += 1;
          else if (pnl < 0) pre.losses += 1;
        }
        continue;
      }

      const bucket = postBuckets.get(ascList[evIdx].id);
      if (!bucket) continue;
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
      const rrVal = Number(t.exit_rr ?? t.rr);
      if (Number.isFinite(rrVal)) {
        bucket.rrSum += rrVal;
        bucket.rrCount += 1;
      }
    }
  }

  // 4. Enrich every event with exact dwell duration, previous gap, cumulative scaling, & post-change outcome
  const enrichedAll = [];
  const strategyTimelines = new Map(); // strategyKey -> { strategyLabel, totalSpanMs, startMs, endMs, segments: [...] }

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

    const initialRisk = firstEvent.prevRiskPerTrade > 0 ? firstEvent.prevRiskPerTrade : null;
    const segments = [];

    // Optional baseline segment before first promotion/demotion
    if (baselineStartMs !== null) {
      const baseDurMs = Math.max(0, firstEvent.timestamp - baselineStartMs);
      segments.push({
        id: `baseline-${key}`,
        kind: 'baseline',
        eventId: null,
        label: 'Initial Tier',
        riskLabel: `${formatRiskPct(firstEvent.prevRiskPerTrade)}/${formatRiskPct(firstEvent.prevMaxTotalRisk)}`,
        startMs: baselineStartMs,
        endMs: firstEvent.timestamp,
        durationMs: baseDurMs,
        durationLabel: formatDurationCompact(baseDurMs),
        tradesCount: pre.tradesCount,
        netPnl: pre.netPnl,
        isCurrent: false,
      });
    }

    for (let i = 0; i < ascList.length; i++) {
      const ev = ascList[i];
      const prevEv = i > 0 ? ascList[i - 1] : null;
      const nextEv = i + 1 < ascList.length ? ascList[i + 1] : null;

      const tierStartMs = ev.timestamp;
      const tierEndMs = nextEv ? nextEv.timestamp : Math.max(nowTs, ev.timestamp);
      const isCurrentTier = !nextEv;
      const tierDurationMs = Math.max(0, tierEndMs - tierStartMs);
      const tierDays = tierDurationMs / MS_DAY;

      const prevTierDurationMs = prevEv
        ? Math.max(0, ev.timestamp - prevEv.timestamp)
        : (baselineStartMs !== null ? Math.max(0, ev.timestamp - baselineStartMs) : null);

      if (prevEv && prevTierDurationMs !== null) {
        cadenceSumMs += prevTierDurationMs;
        cadenceCount += 1;
      }

      if (tierDurationMs > longestTierMs) {
        longestTierMs = tierDurationMs;
        longestTierStrategy = ev.strategyLabel;
      }

      const rawBucket = postBuckets.get(ev.id);
      const postTradesCount = rawBucket?.tradesCount || 0;
      const postWins = rawBucket?.wins || 0;
      const postLosses = rawBucket?.losses || 0;
      const postNetPnl = rawBucket?.netPnl || 0;
      const postWinRate = postTradesCount > 0 ? (postWins / postTradesCount) * 100 : null;
      const postProfitFactor = rawBucket && rawBucket.grossLoss > 0
        ? rawBucket.grossProfit / rawBucket.grossLoss
        : (rawBucket && rawBucket.grossProfit > 0 ? 99.99 : null);
      const postAvgR = rawBucket && rawBucket.rrCount > 0 ? rawBucket.rrSum / rawBucket.rrCount : null;
      const effectiveDaysForVelocity = Math.max(tierDays, 1 / 24); // guard sub-hour spikes
      const pnlPerDay = postTradesCount > 0 ? postNetPnl / effectiveDaysForVelocity : null;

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
        postOutcome: {
          tradesCount: postTradesCount,
          wins: postWins,
          losses: postLosses,
          scratches: rawBucket?.scratches || 0,
          netPnl: postNetPnl,
          winRate: postWinRate,
          profitFactor: postProfitFactor,
          avgR: postAvgR,
          pnlPerDay,
        },
      };

      enrichedAll.push(enriched);

      segments.push({
        id: ev.id,
        kind: ev.action, // 'promote' | 'demote'
        eventId: ev.id,
        label: ev.action === 'promote' ? `Promoted #${i + 1}` : `Demoted #${i + 1}`,
        riskLabel: `${formatRiskPct(ev.nextRiskPerTrade)}/${formatRiskPct(ev.nextMaxTotalRisk)}`,
        startMs: tierStartMs,
        endMs: tierEndMs,
        durationMs: tierDurationMs,
        durationLabel: formatDurationCompact(tierDurationMs),
        tradesCount: postTradesCount,
        netPnl: postNetPnl,
        isCurrent: isCurrentTier,
      });
    }

    const spanStartMs = segments[0]?.startMs ?? firstEvent.timestamp;
    const spanEndMs = segments[segments.length - 1]?.endMs ?? nowTs;
    const totalSpanMs = Math.max(1, spanEndMs - spanStartMs);

    // Assign proportional flex percentages (with tiny visual floor so short intervals remain clickable)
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
      currentRiskLabel: `${formatRiskPct(ascList[ascList.length - 1].nextRiskPerTrade)} / ${formatRiskPct(ascList[ascList.length - 1].nextMaxTotalRisk)}`,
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
  const normActionFilter = actionFilter === 'promote' || actionFilter === 'demote' ? actionFilter : null;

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
  let totalPostChangePnl = 0;
  let totalPostChangeTrades = 0;
  let totalPostChangeWins = 0;
  for (let i = 0; i < scopedEvents.length; i++) {
    const ev = scopedEvents[i];
    if (ev.action === 'promote') promotionsCount += 1;
    else demotionsCount += 1;
    totalPostChangePnl += ev.postOutcome.netPnl;
    totalPostChangeTrades += ev.postOutcome.tradesCount;
    totalPostChangeWins += ev.postOutcome.wins;
  }

  const latestEvent = scopedEvents[0] || null;
  const activeStrategyKey = normStrategyFilter || (latestEvent ? latestEvent.strategyLabel.toLowerCase() : null);
  const activeStrategyTimeline = activeStrategyKey ? (strategyTimelines.get(activeStrategyKey) || null) : null;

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
 * Binary-search + linear interpolation mapper from promotion/demotion events onto
 * a downsampled EquityCurve points array (`[{ x, y, pnl, ts }]`).
 * Runs in O(M log P) with zero extra array allocations per mousemove.
 * Also computes each marker's tier highlight span `[x, endX]` up to the next
 * change of the same strategy (or the right edge of the chart).
 */
export function mapPromotionEventsToEquityCurve(points = [], events = [], nowTs = Date.now()) {
  if (!Array.isArray(points) || points.length < 2 || !Array.isArray(events) || events.length === 0) {
    return [];
  }

  // Extract valid timestamped curve points (already ordered chronologically by EquityCurve)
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
  // Allow slight grace window after the last trade so recent promotions at the right edge remain visible
  const rightGraceTs = Math.max(maxTs, nowTs);

  // Helper: interpolate (x, y, pnl) on curve for any timestamp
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

  // Normalize & sort ascending to derive exact tier end timestamp per strategy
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
      riskStepLabel: `${formatRiskPct(ev.prevRiskPerTrade)}→${formatRiskPct(ev.nextRiskPerTrade)}`,
      capStepLabel: `${formatRiskPct(ev.prevMaxTotalRisk)}→${formatRiskPct(ev.nextMaxTotalRisk)}`,
    });
  }

  return markers;
}

