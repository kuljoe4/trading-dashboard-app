/**
 * Per-Strategy Trade Volume Over Time & Config Change Marker Engine.
 *
 * Performance & resource profile:
 * - Strict O(N) single-pass grouping by strategy label and time-bucket aggregation.
 * - Zero external chart/date library overhead (fast Date field formatting, no Intl inside tight loops).
 * - Coalesces nearby config-change markers to keep charts visually clutter-free.
 * - Computes clean Before vs. After daily trade-rate delta around any config change.
 */

import { resolveTradeStrategyLabel } from './tradeSelectivity.js';

const MS_HOUR = 3_600_000;
const MS_DAY = 86_400_000;
const MS_WEEK = 7 * MS_DAY;
const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const ACTIVITY_RANGE_PRESETS = [
  { id: '1W', label: '7D', ms: 7 * MS_DAY },
  { id: '1M', label: '30D', ms: 30 * MS_DAY },
  { id: '3M', label: '90D', ms: 90 * MS_DAY },
  { id: 'ALL', label: 'All', ms: null },
];

function resolveTradeTs(t) {
  if (!t || typeof t !== 'object') return 0;
  const candidates = [t.entry_ts_ms, t.entry_ts, t.exit_ts_ms, t.exit_ts, t.timestamp_ms, t.timestamp, t.createdAt];
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    if (typeof c === 'number' && Number.isFinite(c) && c > 0) return c;
    if (typeof c === 'string' && c.length > 0) {
      const parsed = Date.parse(c);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
  }
  return 0;
}

function isValidTradeForActivity(t) {
  if (!t || typeof t !== 'object') return false;
  if (t.status === 'ENTRY_FAILED' || t.is_reconciliation) return false;
  return resolveTradeTs(t) > 0;
}

export function formatShortAxisDate(tsMs, includeTime = false) {
  const d = new Date(tsMs);
  const mon = SHORT_MONTHS[d.getMonth()];
  const day = d.getDate();
  if (!includeTime) return `${mon} ${day}`;
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${mon} ${day}, ${hh}:${mm}`;
}

function floorToBucket(tsMs, bucketMs) {
  if (bucketMs === MS_DAY) {
    const d = new Date(tsMs);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  }
  if (bucketMs === MS_WEEK) {
    const d = new Date(tsMs);
    const dayOfWeek = (d.getDay() + 6) % 7; // Monday start
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() - dayOfWeek).getTime();
  }
  return Math.floor(tsMs / bucketMs) * bucketMs;
}

function chooseAutoBucketMs(spanMs) {
  if (spanMs <= 2 * MS_DAY) return MS_HOUR;
  if (spanMs <= 5 * MS_DAY) return 4 * MS_HOUR;
  if (spanMs <= 90 * MS_DAY) return MS_DAY;
  return MS_WEEK;
}

function resolveBucketMs(granularity, spanMs) {
  if (granularity === 'hour') return MS_HOUR;
  if (granularity === 'day') return MS_DAY;
  if (granularity === 'week') return MS_WEEK;
  return chooseAutoBucketMs(spanMs);
}

function normalizeEventForStrategy(ev) {
  if (!ev || typeof ev !== 'object') return null;
  const action = ev.action === 'config_change' || ev.action === 'promote' || ev.action === 'demote' ? ev.action : null;
  if (!action) return null;

  const ts = Number(ev.timestamp ?? (ev.created_at ? Date.parse(ev.created_at) : NaN));
  if (!Number.isFinite(ts) || ts <= 0) return null;

  const strategyLabel = String(ev.strategy_label || ev.strategyLabel || 'Momentum Strategy').trim() || 'Momentum Strategy';
  const mode = typeof ev.mode === 'string' && ev.mode.trim() ? ev.mode.trim().toLowerCase() : null;
  const changes = Array.isArray(ev.changes) ? ev.changes : [];
  const categories = Array.isArray(ev.categories) ? ev.categories : [];
  const editCount = Number(ev.edit_count ?? ev.editCount ?? changes.length) || 0;
  const summary =
    typeof ev.summary === 'string' && ev.summary.trim()
      ? ev.summary.trim()
      : action === 'config_change'
        ? editCount > 0
          ? `${editCount} parameter ${editCount === 1 ? 'update' : 'updates'}`
          : 'Config updated'
        : action === 'promote'
          ? 'Risk promoted'
          : 'Risk demoted';

  return {
    id: ev.id || `${action}-${ts}-${strategyLabel}`,
    action,
    timestamp: ts,
    strategyLabel,
    mode,
    summary,
    changes,
    categories,
    editCount,
    prevRisk: Number(ev.prev_risk_pct_per_trade ?? ev.prevRiskPerTrade ?? 0) || 0,
    nextRisk: Number(ev.next_risk_pct_per_trade ?? ev.nextRiskPerTrade ?? 0) || 0,
  };
}

/**
 * Computes Before vs. After daily trade rate around a config change timestamp.
 * Uses up to a 7-day symmetric comparison window bounded by the strategy's observed range.
 */
function computeBeforeAfterRate(sortedTradeTimestamps, eventTs, minTs, maxTs) {
  if (sortedTradeTimestamps.length === 0) return null;
  const beforeSpanMs = Math.max(0, eventTs - minTs);
  const afterSpanMs = Math.max(0, maxTs - eventTs);
  if (beforeSpanMs < MS_HOUR || afterSpanMs < MS_HOUR) return null;

  const windowMs = Math.min(7 * MS_DAY, Math.max(MS_DAY, Math.min(beforeSpanMs, afterSpanMs)));
  const beforeStart = Math.max(minTs, eventTs - windowMs);
  const afterEnd = Math.min(maxTs, eventTs + windowMs);
  const actualBeforeDays = Math.max(1 / 24, (eventTs - beforeStart) / MS_DAY);
  const actualAfterDays = Math.max(1 / 24, (afterEnd - eventTs) / MS_DAY);

  let beforeCount = 0;
  let afterCount = 0;
  for (let i = 0; i < sortedTradeTimestamps.length; i++) {
    const ts = sortedTradeTimestamps[i];
    if (ts >= beforeStart && ts < eventTs) beforeCount++;
    else if (ts >= eventTs && ts <= afterEnd) afterCount++;
  }

  const beforePerDay = Math.round((beforeCount / actualBeforeDays) * 10) / 10;
  const afterPerDay = Math.round((afterCount / actualAfterDays) * 10) / 10;
  const pctChange =
    beforePerDay > 0 ? Math.round(((afterPerDay - beforePerDay) / beforePerDay) * 100) : null;

  return {
    beforeCount,
    afterCount,
    beforePerDay,
    afterPerDay,
    pctChange,
  };
}

/**
 * Extracts list of strategy names + trade/config counts in a single O(N + E) pass.
 */
export function summarizeActivityStrategies(trades, promotionEvents = [], mode = null) {
  const map = new Map();
  const normMode = typeof mode === 'string' && mode !== 'all' ? mode.toLowerCase() : null;

  if (Array.isArray(trades)) {
    for (let i = 0; i < trades.length; i++) {
      const t = trades[i];
      if (!isValidTradeForActivity(t)) continue;
      const lbl = resolveTradeStrategyLabel(t);
      let entry = map.get(lbl);
      if (!entry) {
        entry = { strategyLabel: lbl, tradeCount: 0, configChangeCount: 0 };
        map.set(lbl, entry);
      }
      entry.tradeCount++;
    }
  }

  if (Array.isArray(promotionEvents)) {
    for (let i = 0; i < promotionEvents.length; i++) {
      const ev = normalizeEventForStrategy(promotionEvents[i]);
      if (!ev) continue;
      if (normMode && ev.mode && ev.mode !== normMode) continue;
      const entry = map.get(ev.strategyLabel);
      if (entry && ev.action === 'config_change') {
        entry.configChangeCount++;
      }
    }
  }

  const list = Array.from(map.values());
  list.sort((a, b) => (b.tradeCount - a.tradeCount) || a.strategyLabel.localeCompare(b.strategyLabel));
  return list;
}

/**
 * Builds the time-bucketed trade count series + projected config-change vertical markers
 * strictly for ONE strategy.
 */
export function buildStrategyTradeActivitySeries({
  trades = [],
  promotionEvents = [],
  strategyLabel = null,
  mode = null,
  rangePreset = 'ALL',
  granularity = 'auto',
  includeRiskEvents = true,
} = {}) {
  const normMode = typeof mode === 'string' && mode !== 'all' ? mode.toLowerCase() : null;
  const targetLabel = typeof strategyLabel === 'string' && strategyLabel.trim() ? strategyLabel.trim() : null;

  // 1) Collect timestamps for this strategy in O(N)
  const rawTrades = [];
  let prevTs = -Infinity;
  let isSorted = true;

  if (Array.isArray(trades)) {
    for (let i = 0; i < trades.length; i++) {
      const t = trades[i];
      if (!isValidTradeForActivity(t)) continue;
      const lbl = resolveTradeStrategyLabel(t);
      if (targetLabel && lbl !== targetLabel) continue;
      const ts = resolveTradeTs(t);
      if (ts < prevTs) isSorted = false;
      prevTs = ts;
      const pnl = Number(t.pnl);
      rawTrades.push({
        ts,
        pnl: Number.isFinite(pnl) ? pnl : 0,
      });
    }
  }

  if (rawTrades.length === 0) {
    return null;
  }

  if (!isSorted && rawTrades.length > 1) {
    rawTrades.sort((a, b) => a.ts - b.ts);
  }

  const fullMinTs = rawTrades[0].ts;
  const fullMaxTs = rawTrades[rawTrades.length - 1].ts;

  // 2) Apply range preset cutoff
  const presetObj = ACTIVITY_RANGE_PRESETS.find((p) => p.id === rangePreset);
  const cutoffTs = presetObj?.ms ? Math.max(fullMinTs, fullMaxTs - presetObj.ms) : fullMinTs;

  const filteredTrades = cutoffTs > fullMinTs ? rawTrades.filter((r) => r.ts >= cutoffTs) : rawTrades;
  const activeTrades = filteredTrades.length > 0 ? filteredTrades : rawTrades;

  const rangeMinTs = activeTrades[0].ts;
  const rangeMaxTs = activeTrades[activeTrades.length - 1].ts;
  const spanMs = Math.max(MS_HOUR, rangeMaxTs - rangeMinTs);

  // 3) Build contiguous time buckets so quiet/zero-trade periods are honestly visible
  const bucketMs = resolveBucketMs(granularity, spanMs);
  const startBucketTs = floorToBucket(rangeMinTs, bucketMs);
  const endBucketTs = floorToBucket(rangeMaxTs, bucketMs);
  const rawBucketCount = Math.floor((endBucketTs - startBucketTs) / bucketMs) + 1;

  // Keep bar density crisp and uncluttered (auto-step up if user forced hourly on a 6-month history)
  let effectiveBucketMs = bucketMs;
  if (rawBucketCount > 90) {
    effectiveBucketMs = bucketMs < MS_DAY ? MS_DAY : MS_WEEK;
  }

  const alignedStart = floorToBucket(rangeMinTs, effectiveBucketMs);
  const alignedEnd = floorToBucket(rangeMaxTs, effectiveBucketMs);

  // If still > 120 buckets (e.g., multi-year history), widen bucketMs evenly
  if (Math.floor((alignedEnd - alignedStart) / effectiveBucketMs) + 1 > 120) {
    effectiveBucketMs = Math.ceil((alignedEnd - alignedStart + MS_DAY) / 90);
  }

  const bucketMap = new Map();
  // Single-pass running streak tracker across chronologically sorted activeTrades
  let runningStreak = 0;
  let maxWinStreak = 0;
  let maxLossStreak = 0;
  let winRunCount = 0;
  let winRunLenSum = 0;
  let lossRunCount = 0;
  let lossRunLenSum = 0;
  let winRuns3Plus = 0;
  let lossRuns3Plus = 0;

  const finalizeRun = (s) => {
    if (s > 0) {
      winRunCount++;
      winRunLenSum += s;
      if (s >= 3) winRuns3Plus++;
    } else if (s < 0) {
      const len = -s;
      lossRunCount++;
      lossRunLenSum += len;
      if (len >= 3) lossRuns3Plus++;
    }
  };

  for (let i = 0; i < activeTrades.length; i++) {
    const tr = activeTrades[i];
    if (tr.pnl > 0) {
      if (runningStreak < 0) finalizeRun(runningStreak);
      runningStreak = runningStreak > 0 ? runningStreak + 1 : 1;
      if (runningStreak > maxWinStreak) maxWinStreak = runningStreak;
    } else if (tr.pnl < 0) {
      if (runningStreak > 0) finalizeRun(runningStreak);
      runningStreak = runningStreak < 0 ? runningStreak - 1 : -1;
      if (-runningStreak > maxLossStreak) maxLossStreak = -runningStreak;
    }

    const bTs =
      effectiveBucketMs === MS_DAY || effectiveBucketMs === MS_WEEK || effectiveBucketMs === MS_HOUR || effectiveBucketMs === 4 * MS_HOUR
        ? floorToBucket(tr.ts, effectiveBucketMs)
        : alignedStart + Math.floor((tr.ts - alignedStart) / effectiveBucketMs) * effectiveBucketMs;
    let b = bucketMap.get(bTs);
    if (!b) {
      b = {
        count: 0,
        wins: 0,
        losses: 0,
        netPnl: 0,
        endStreak: 0,
        maxWinStreak: 0,
        maxLossStreak: 0,
        peakSignedStreak: 0,
      };
      bucketMap.set(bTs, b);
    }
    b.count++;
    if (tr.pnl > 0) b.wins++;
    else if (tr.pnl < 0) b.losses++;
    b.netPnl += tr.pnl;
    b.endStreak = runningStreak;
    if (runningStreak > b.maxWinStreak) b.maxWinStreak = runningStreak;
    if (runningStreak < 0 && -runningStreak > b.maxLossStreak) b.maxLossStreak = -runningStreak;
    if (Math.abs(runningStreak) >= Math.abs(b.peakSignedStreak)) {
      b.peakSignedStreak = runningStreak;
    }
  }
  finalizeRun(runningStreak);

  const primaryStreaks = {
    currentStreak: runningStreak,
    maxWinStreak,
    maxLossStreak,
    avgWinStreak: winRunCount > 0 ? Math.round((winRunLenSum / winRunCount) * 10) / 10 : 0,
    avgLossStreak: lossRunCount > 0 ? Math.round((lossRunLenSum / lossRunCount) * 10) / 10 : 0,
    winRuns3Plus,
    lossRuns3Plus,
    maxAbsStreak: Math.max(1, maxWinStreak, maxLossStreak),
  };

  const includeTime = effectiveBucketMs < MS_DAY;
  const buckets = [];
  let cumulative = 0;
  let cumulativeWins = 0;
  let cumulativePnl = 0;
  let maxBucketCount = 0;
  let minCumPnl = 0;
  let maxCumPnl = 0;

  // Fill every contiguous period from start -> end so gaps (zero-trade days after tightening config) stand out cleanly
  const totalSlots = Math.max(1, Math.min(120, Math.floor((alignedEnd - alignedStart) / effectiveBucketMs) + 1));
  let carryStreak = 0;
  for (let idx = 0; idx < totalSlots; idx++) {
    const bTs =
      effectiveBucketMs === MS_DAY
        ? new Date(new Date(alignedStart).getFullYear(), new Date(alignedStart).getMonth(), new Date(alignedStart).getDate() + idx).getTime()
        : alignedStart + idx * effectiveBucketMs;
    const hit = bucketMap.get(bTs);
    const count = hit ? hit.count : 0;
    const wins = hit ? hit.wins : 0;
    const losses = hit ? hit.losses : 0;
    const netPnl = hit ? Math.round(hit.netPnl * 100) / 100 : 0;
    cumulative += count;
    cumulativeWins += wins;
    cumulativePnl = Math.round((cumulativePnl + netPnl) * 100) / 100;
    const cumWinRate = cumulative > 0 ? Math.round((cumulativeWins / cumulative) * 1000) / 10 : 0;

    if (hit) carryStreak = hit.endStreak;
    const peakSignedStreak = hit ? hit.peakSignedStreak : 0;

    if (count > maxBucketCount) maxBucketCount = count;
    if (cumulativePnl < minCumPnl) minCumPnl = cumulativePnl;
    if (cumulativePnl > maxCumPnl) maxCumPnl = cumulativePnl;

    buckets.push({
      index: idx,
      ts: bTs,
      endTs: bTs + effectiveBucketMs,
      label: formatShortAxisDate(bTs, includeTime),
      count,
      cumulative,
      wins,
      losses,
      netPnl,
      cumPnl: cumulativePnl,
      cumWinRate,
      endStreak: carryStreak,
      peakSignedStreak,
      maxWinStreak: hit ? hit.maxWinStreak : 0,
      maxLossStreak: hit ? hit.maxLossStreak : 0,
    });
  }

  const domainStartTs = buckets[0].ts;
  const domainEndTs = buckets[buckets.length - 1].endTs;
  const domainSpanMs = Math.max(1, domainEndTs - domainStartTs);

  // 4) Match strategy-scoped config change (and optional risk promote/demote) events inside visible window
  const rawTimestamps = rawTrades.map((r) => r.ts);
  const matchingEvents = [];

  if (Array.isArray(promotionEvents)) {
    for (let i = 0; i < promotionEvents.length; i++) {
      const ev = normalizeEventForStrategy(promotionEvents[i]);
      if (!ev) continue;
      if (targetLabel && ev.strategyLabel !== targetLabel) continue;
      if (normMode && ev.mode && ev.mode !== normMode) continue;
      if (!includeRiskEvents && ev.action !== 'config_change') continue;
      if (ev.timestamp < domainStartTs || ev.timestamp > domainEndTs) continue;
      matchingEvents.push(ev);
    }
  }

  matchingEvents.sort((a, b) => a.timestamp - b.timestamp);

  // Coalesce markers sitting within 2.5% of horizontal span so markers NEVER overlap or clutter the chart
  const markers = [];
  for (let i = 0; i < matchingEvents.length; i++) {
    const ev = matchingEvents[i];
    const ratio = Math.max(0, Math.min(1, (ev.timestamp - domainStartTs) / domainSpanMs));
    const prev = markers.length > 0 ? markers[markers.length - 1] : null;
    const rateShift = computeBeforeAfterRate(rawTimestamps, ev.timestamp, fullMinTs, fullMaxTs);

    if (prev && Math.abs(ratio - prev.ratio) < 0.025) {
      prev.events.push({ ...ev, rateShift });
      if (ev.action === 'config_change') prev.hasConfigChange = true;
      prev.count = prev.events.length;
    } else {
      markers.push({
        id: ev.id,
        ts: ev.timestamp,
        ratio,
        action: ev.action,
        hasConfigChange: ev.action === 'config_change',
        dateLabel: formatShortAxisDate(ev.timestamp, true),
        count: 1,
        events: [{ ...ev, rateShift }],
      });
    }
  }

  const totalDays = Math.max(1 / 24, (domainEndTs - domainStartTs) / MS_DAY);
  const avgPerDay = Math.round((activeTrades.length / totalDays) * 10) / 10;
  const bucketUnitLabel =
    effectiveBucketMs === MS_HOUR
      ? 'hr'
      : effectiveBucketMs === 4 * MS_HOUR
        ? '4h'
        : effectiveBucketMs === MS_DAY
          ? 'day'
          : 'wk';

  return {
    strategyLabel: targetLabel || resolveTradeStrategyLabel(trades[0]),
    totalTrades: activeTrades.length,
    totalInStrategy: rawTrades.length,
    avgPerDay,
    maxBucketCount: Math.max(1, maxBucketCount),
    maxCumulative: Math.max(1, cumulative),
    minCumPnl,
    maxCumPnl,
    netPnl: cumulativePnl,
    bucketMs: effectiveBucketMs,
    bucketUnitLabel,
    domainStartTs,
    domainEndTs,
    buckets,
    markers,
    streaks: primaryStreaks,
    configChangeCount: matchingEvents.filter((e) => e.action === 'config_change').length,
    totalMarkerEvents: matchingEvents.length,
  };
}

/**
 * Aligns a second strategy's trades onto an existing primary series' exact time buckets in O(N),
 * enabling apples-to-apples visual comparison overlays on the same time axis.
 */
export function alignComparisonStrategySeries({
  trades = [],
  strategyLabel,
  primarySeries,
} = {}) {
  if (!primarySeries || !Array.isArray(primarySeries.buckets) || primarySeries.buckets.length === 0) {
    return null;
  }
  const target = typeof strategyLabel === 'string' ? strategyLabel.trim() : '';
  if (!target) return null;

  const { buckets: baseBuckets, domainStartTs, domainEndTs, bucketMs } = primarySeries;
  const matchedTrades = [];
  let prevTs = -Infinity;
  let isSorted = true;

  if (Array.isArray(trades)) {
    for (let i = 0; i < trades.length; i++) {
      const t = trades[i];
      if (!isValidTradeForActivity(t)) continue;
      if (resolveTradeStrategyLabel(t) !== target) continue;
      const ts = resolveTradeTs(t);
      if (ts < domainStartTs || ts > domainEndTs) continue;
      if (ts < prevTs) isSorted = false;
      prevTs = ts;
      const pnl = Number(t.pnl);
      matchedTrades.push({ ts, pnl: Number.isFinite(pnl) ? pnl : 0 });
    }
  }

  if (!isSorted && matchedTrades.length > 1) {
    matchedTrades.sort((a, b) => a.ts - b.ts);
  }

  const bucketMap = new Map();
  let runningStreak = 0;
  let maxWinStreak = 0;
  let maxLossStreak = 0;
  let winRunCount = 0;
  let winRunLenSum = 0;
  let lossRunCount = 0;
  let lossRunLenSum = 0;
  let winRuns3Plus = 0;
  let lossRuns3Plus = 0;

  const finalizeRun = (s) => {
    if (s > 0) {
      winRunCount++;
      winRunLenSum += s;
      if (s >= 3) winRuns3Plus++;
    } else if (s < 0) {
      const len = -s;
      lossRunCount++;
      lossRunLenSum += len;
      if (len >= 3) lossRuns3Plus++;
    }
  };

  for (let i = 0; i < matchedTrades.length; i++) {
    const tr = matchedTrades[i];
    if (tr.pnl > 0) {
      if (runningStreak < 0) finalizeRun(runningStreak);
      runningStreak = runningStreak > 0 ? runningStreak + 1 : 1;
      if (runningStreak > maxWinStreak) maxWinStreak = runningStreak;
    } else if (tr.pnl < 0) {
      if (runningStreak > 0) finalizeRun(runningStreak);
      runningStreak = runningStreak < 0 ? runningStreak - 1 : -1;
      if (-runningStreak > maxLossStreak) maxLossStreak = -runningStreak;
    }

    const bTs =
      bucketMs === MS_DAY || bucketMs === MS_WEEK || bucketMs === MS_HOUR || bucketMs === 4 * MS_HOUR
        ? floorToBucket(tr.ts, bucketMs)
        : domainStartTs + Math.floor((tr.ts - domainStartTs) / bucketMs) * bucketMs;
    let hit = bucketMap.get(bTs);
    if (!hit) {
      hit = { count: 0, wins: 0, losses: 0, netPnl: 0, endStreak: 0, peakSignedStreak: 0 };
      bucketMap.set(bTs, hit);
    }
    hit.count++;
    if (tr.pnl > 0) hit.wins++;
    else if (tr.pnl < 0) hit.losses++;
    hit.netPnl += tr.pnl;
    hit.endStreak = runningStreak;
    if (Math.abs(runningStreak) >= Math.abs(hit.peakSignedStreak)) {
      hit.peakSignedStreak = runningStreak;
    }
  }
  finalizeRun(runningStreak);

  let cumulative = 0;
  let cumulativeWins = 0;
  let cumulativePnl = 0;
  let maxBucketCount = 0;
  let minCumPnl = 0;
  let maxCumPnl = 0;
  let carryStreak = 0;

  const alignedBuckets = baseBuckets.map((b) => {
    const hit = bucketMap.get(b.ts);
    const count = hit ? hit.count : 0;
    const wins = hit ? hit.wins : 0;
    const losses = hit ? hit.losses : 0;
    const netPnl = hit ? Math.round(hit.netPnl * 100) / 100 : 0;
    cumulative += count;
    cumulativeWins += wins;
    cumulativePnl = Math.round((cumulativePnl + netPnl) * 100) / 100;
    const cumWinRate = cumulative > 0 ? Math.round((cumulativeWins / cumulative) * 1000) / 10 : 0;

    if (hit) carryStreak = hit.endStreak;
    const peakSignedStreak = hit ? hit.peakSignedStreak : 0;

    if (count > maxBucketCount) maxBucketCount = count;
    if (cumulativePnl < minCumPnl) minCumPnl = cumulativePnl;
    if (cumulativePnl > maxCumPnl) maxCumPnl = cumulativePnl;

    return {
      index: b.index,
      ts: b.ts,
      count,
      cumulative,
      wins,
      losses,
      netPnl,
      cumPnl: cumulativePnl,
      cumWinRate,
      endStreak: carryStreak,
      peakSignedStreak,
    };
  });

  return {
    strategyLabel: target,
    totalTrades: matchedTrades.length,
    maxBucketCount: Math.max(1, maxBucketCount),
    maxCumulative: Math.max(1, cumulative),
    minCumPnl,
    maxCumPnl,
    netPnl: cumulativePnl,
    streaks: {
      currentStreak: runningStreak,
      maxWinStreak,
      maxLossStreak,
      avgWinStreak: winRunCount > 0 ? Math.round((winRunLenSum / winRunCount) * 10) / 10 : 0,
      avgLossStreak: lossRunCount > 0 ? Math.round((lossRunLenSum / lossRunCount) * 10) / 10 : 0,
      winRuns3Plus,
      lossRuns3Plus,
      maxAbsStreak: Math.max(1, maxWinStreak, maxLossStreak),
    },
    buckets: alignedBuckets,
  };
}
