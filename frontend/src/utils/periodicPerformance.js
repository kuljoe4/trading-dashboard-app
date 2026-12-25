export const PERIODIC_TIMEFRAME_LIMITS = Object.freeze({
  '7D': 250,
  '14D': 500,
  '4W': 1000,
  '6M': 3000,
  '1Y': 5000,
});

export function getPeriodicFetchLimit(timeframe) {
  return PERIODIC_TIMEFRAME_LIMITS[timeframe] || 250;
}

export function resolveAdaptivePeriodicLimit(timeframe, closedCounts) {
  if (closedCounts && typeof closedCounts === 'object') {
    const rawBucket = closedCounts[timeframe];
    const hasBucket = rawBucket !== undefined && rawBucket !== null && Number.isFinite(Number(rawBucket));
    const bucketCount = hasBucket
      ? Number(rawBucket)
      : (closedCounts.total !== undefined && closedCounts.total !== null && Number.isFinite(Number(closedCounts.total))
          ? Number(closedCounts.total)
          : null);

    if (bucketCount !== null) {
      const has30d = closedCounts['30D'] !== undefined && closedCounts['30D'] !== null && Number.isFinite(Number(closedCounts['30D']));
      const badge30d = has30d ? Number(closedCounts['30D']) : 0;
      const actualCount = Math.max(0, bucketCount, badge30d);
      return {
        limit: Math.min(Math.max(actualCount, 1), 50000),
        actualCount,
        isKnown: true,
      };
    }
  }

  return {
    limit: getPeriodicFetchLimit(timeframe),
    actualCount: null,
    isKnown: false,
  };
}

export function resolveAdaptiveHistoryTradeLimit(tradeLimitPref = 'AUTO', timeRange = 'ALL', closedCounts = null) {
  const countsValid = closedCounts && typeof closedCounts === 'object';
  const totalKnown = countsValid && Number.isFinite(Number(closedCounts.total))
    ? Math.max(0, Number(closedCounts.total))
    : null;

  const pickRangeCount = () => {
    if (!countsValid) return null;
    if (timeRange === '24H' || timeRange === '7D') {
      const c = Number(closedCounts['7D']);
      return Number.isFinite(c) ? Math.max(0, c) : totalKnown;
    }
    if (timeRange === '30D') {
      const c = Number(closedCounts['30D']);
      return Number.isFinite(c) ? Math.max(0, c) : totalKnown;
    }
    return totalKnown;
  };

  const rangeCount = pickRangeCount();

  if (tradeLimitPref === 'AUTO') {
    if (rangeCount !== null) {
      return {
        limit: Math.min(Math.max(rangeCount, 1), 50000),
        actualCount: rangeCount,
        totalCount: totalKnown,
        isKnown: true,
        isAdaptive: true,
      };
    }
    const fallback = timeRange === '24H' || timeRange === '7D' ? 250 : timeRange === '30D' ? 1000 : 1000;
    return {
      limit: fallback,
      actualCount: null,
      totalCount: totalKnown,
      isKnown: false,
      isAdaptive: true,
    };
  }

  if (tradeLimitPref === 'ALL') {
    const resolved = totalKnown !== null ? Math.min(Math.max(totalKnown, 1), 50000) : 50000;
    return {
      limit: resolved,
      actualCount: rangeCount ?? totalKnown,
      totalCount: totalKnown,
      isKnown: totalKnown !== null,
      isAdaptive: false,
    };
  }

  const numericPref = Math.min(Math.max(Number(tradeLimitPref) || 250, 1), 50000);
  const capped = totalKnown !== null ? Math.min(Math.max(totalKnown, 1), numericPref) : numericPref;
  return {
    limit: capped,
    actualCount: rangeCount,
    totalCount: totalKnown,
    isKnown: totalKnown !== null,
    isAdaptive: false,
  };
}

export const SESSION_LIMIT_PRESETS = Object.freeze(['AUTO', 20, 50, 100, 'ALL']);
export const SESSION_LIMIT_MIN = 1;
export const SESSION_LIMIT_MAX = 500;

export function sanitizeCustomSessionLimit(raw) {
  if (raw === null || raw === undefined) return null;
  const str = String(raw).trim();
  if (!str) return null;
  const parsed = Number(str);
  if (!Number.isFinite(parsed) || parsed < SESSION_LIMIT_MIN) return null;
  return Math.min(Math.max(Math.round(parsed), SESSION_LIMIT_MIN), SESSION_LIMIT_MAX);
}

export function resolveAdaptiveSessionLimit(sessionLimitPref = 'AUTO', sessionCounts = null, activeMode = 'paper', visibleCount = 10) {
  const countsValid = sessionCounts && typeof sessionCounts === 'object';
  const totalKnown = countsValid && Number.isFinite(Number(sessionCounts.total))
    ? Math.max(0, Number(sessionCounts.total))
    : null;
  const modeKnown = countsValid && Number.isFinite(Number(sessionCounts[activeMode]))
    ? Math.max(0, Number(sessionCounts[activeMode]))
    : totalKnown;

  if (sessionLimitPref === 'AUTO') {
    if (totalKnown !== null) {
      // Ensure sessions in non-dominant modes aren't buried behind newer sessions of other modes,
      // while avoiding excessive over-fetch on multi-hundred-session databases.
      const target = totalKnown <= 200
        ? totalKnown
        : Math.min(totalKnown, Math.max(visibleCount * 3, 40));
      return {
        limit: Math.min(Math.max(target, SESSION_LIMIT_MIN), SESSION_LIMIT_MAX),
        modeCount: modeKnown,
        totalCount: totalKnown,
        isKnown: true,
        isAdaptive: true,
      };
    }
    return {
      limit: Math.min(Math.max(visibleCount * 3, 20), SESSION_LIMIT_MAX),
      modeCount: null,
      totalCount: null,
      isKnown: false,
      isAdaptive: true,
    };
  }

  if (sessionLimitPref === 'ALL') {
    const resolved = totalKnown !== null
      ? Math.min(Math.max(totalKnown, SESSION_LIMIT_MIN), SESSION_LIMIT_MAX)
      : SESSION_LIMIT_MAX;
    return {
      limit: resolved,
      modeCount: modeKnown,
      totalCount: totalKnown,
      isKnown: totalKnown !== null,
      isAdaptive: false,
    };
  }

  const numericPref = sanitizeCustomSessionLimit(sessionLimitPref) ?? 20;
  const resolved = totalKnown !== null
    ? Math.min(Math.max(totalKnown, SESSION_LIMIT_MIN), numericPref)
    : numericPref;
  return {
    limit: resolved,
    modeCount: modeKnown,
    totalCount: totalKnown,
    isKnown: totalKnown !== null,
    isAdaptive: false,
  };
}

export function resolveExplicitTradeMode(trade) {
  if (!trade || typeof trade !== 'object') return null;
  if (trade.trading_mode) return String(trade.trading_mode).toLowerCase();
  if (trade.tradingMode) return String(trade.tradingMode).toLowerCase();
  if (typeof trade.paper_mode === 'boolean') return trade.paper_mode ? 'paper' : 'live';
  if (typeof trade.paperMode === 'boolean') return trade.paperMode ? 'paper' : 'live';
  return null;
}

export function isClosedValidTrade(trade, activeMode = null) {
  if (!trade || typeof trade !== 'object') return false;
  if (trade.status === 'OPEN' || trade.status === 'ENTRY_FAILED') return false;
  if (trade.is_reconciliation === true) return false;
  if (activeMode) {
    const tradeMode = resolveExplicitTradeMode(trade);
    if (tradeMode && tradeMode !== String(activeMode).toLowerCase()) {
      return false;
    }
  }
  return true;
}

export function getTradeExitMs(trade) {
  if (!trade) return 0;
  if (typeof trade.exit_ts_ms === 'number' && Number.isFinite(trade.exit_ts_ms) && trade.exit_ts_ms > 0) {
    return trade.exit_ts_ms;
  }
  if (trade.exit_ts) {
    const parsed = new Date(trade.exit_ts).getTime();
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

export function computePeriodicBuckets({ trades = [], timeframe = '7D', nowTs = Date.now() } = {}) {
  const now = new Date(nowTs);
  const buckets = [];

  if (timeframe === '7D' || timeframe === '14D') {
    const numDays = timeframe === '7D' ? 7 : 14;
    for (let i = numDays - 1; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
      const dateKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const label = d.toLocaleDateString([], { month: 'short', day: 'numeric' });
      buckets.push({
        id: dateKey,
        label,
        subLabel: d.toLocaleDateString([], { weekday: 'short' }),
        startMs: new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(),
        endMs: new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime() - 1,
        pnl: 0,
        tradesCount: 0,
        winCount: 0,
      });
    }
  } else if (timeframe === '4W' || timeframe === '8W') {
    const numWeeks = timeframe === '4W' ? 4 : 8;
    for (let i = numWeeks - 1; i >= 0; i--) {
      const start = new Date(now);
      start.setDate(now.getDate() - (now.getDay() + i * 7));
      start.setHours(0, 0, 0, 0);

      const end = new Date(start);
      end.setDate(start.getDate() + 6);
      end.setHours(23, 59, 59, 999);

      const label = `W${numWeeks - i}`;
      const subLabel = `${start.getDate()} ${start.toLocaleDateString([], { month: 'short' })}`;

      buckets.push({
        id: `week-${i}`,
        label,
        subLabel,
        startMs: start.getTime(),
        endMs: end.getTime(),
        pnl: 0,
        tradesCount: 0,
        winCount: 0,
      });
    }
  } else {
    const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const numMonths = timeframe === '3M' ? 3 : timeframe === '1Y' ? 12 : 6;

    for (let i = numMonths - 1; i >= 0; i--) {
      const first = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const last = new Date(now.getFullYear(), now.getMonth() - i + 1, 0, 23, 59, 59, 999);
      buckets.push({
        id: `month-${first.getFullYear()}-${first.getMonth()}`,
        label: monthNames[first.getMonth()],
        subLabel: String(first.getFullYear()),
        startMs: first.getTime(),
        endMs: last.getTime(),
        pnl: 0,
        tradesCount: 0,
        winCount: 0,
      });
    }
  }

  for (let i = 0; i < trades.length; i++) {
    const t = trades[i];
    if (!t) continue;
    const ts = getTradeExitMs(t);
    if (!ts) continue;

    for (let b = 0; b < buckets.length; b++) {
      const bucket = buckets[b];
      if (ts >= bucket.startMs && ts <= bucket.endMs) {
        const pnl = Number(t.pnl || 0);
        if (!Number.isFinite(pnl)) break;
        bucket.pnl += pnl;
        bucket.tradesCount++;
        if (pnl > 0) bucket.winCount++;
        break;
      }
    }
  }

  let maxVal = 0;
  for (let i = 0; i < buckets.length; i++) {
    const absVal = Math.abs(buckets[i].pnl);
    if (absVal > maxVal) maxVal = absVal;
  }
  if (maxVal === 0) maxVal = 500;

  return { buckets, maxVal };
}

export function computePeriodBadges({ trades = [], nowTs = Date.now() } = {}) {
  const now = new Date(nowTs);
  // Align TODAY, 7D, and 30D to local midnight boundaries so 7D badge matches 7D chart Net total
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime() - 1;
  const sevenDaysStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6).getTime();
  const thirtyDaysStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 29).getTime();

  let today = 0;
  let d7 = 0;
  let d30 = 0;

  for (let i = 0; i < trades.length; i++) {
    const t = trades[i];
    if (!t) continue;
    const ts = getTradeExitMs(t);
    if (!ts || ts > todayEnd) continue;

    const pnl = Number(t.pnl || 0);
    if (!Number.isFinite(pnl)) continue;
    if (ts >= todayStart) today += pnl;
    if (ts >= sevenDaysStart) d7 += pnl;
    if (ts >= thirtyDaysStart) d30 += pnl;
  }

  return { today, d7, d30 };
}

export function getNextAdaptiveTradeStep(currentLoadedCount = 0, serverTotalCount = null) {
  const loaded = Math.max(0, Number(currentLoadedCount) || 0);
  const total = serverTotalCount !== null && serverTotalCount !== undefined && Number.isFinite(Number(serverTotalCount))
    ? Math.max(0, Number(serverTotalCount))
    : null;

  if (total !== null && loaded >= total) {
    return { canIncrease: false, nextLimit: loaded, stepDelta: 0, remainingTrades: 0, isAll: true };
  }

  const steps = [250, 1000, 2500, 5000, 10000, 50000];
  let nextLimit = steps.find(s => s > loaded) || 50000;
  if (total !== null && nextLimit >= total) {
    nextLimit = Math.min(50000, Math.max(total, 1));
  }

  const remainingTrades = total !== null ? Math.max(0, total - loaded) : null;
  const stepDelta = Math.max(0, nextLimit - loaded);
  return {
    canIncrease: stepDelta > 0,
    nextLimit,
    stepDelta,
    remainingTrades,
    isAll: total !== null ? nextLimit >= total : nextLimit >= 50000,
  };
}

export function filterHistorySessions({
  sessions = [],
  lifetimeMode = 'paper',
  search = '',
  hideEmptySessions = true,
  strategyLabelResolver = null,
} = {}) {
  const term = String(search || '').toLowerCase().trim();
  const termUpper = term.toUpperCase();
  const modeMatched = [];
  const visible = [];
  let hiddenEmptyCount = 0;

  for (let i = 0; i < (sessions?.length || 0); i++) {
    const s = sessions[i];
    if (!s) continue;
    const sessionMode = s.tradingMode
      ? String(s.tradingMode).toLowerCase()
      : (s.paperMode ? 'paper' : (s.config?.trading_mode || 'live'));
    if (sessionMode !== String(lifetimeMode).toLowerCase()) continue;

    if (term) {
      const rawLabel = typeof strategyLabelResolver === 'function'
        ? String(strategyLabelResolver(s) || '')
        : String(s.strategy_label || s.config?.strategy_label || '');
      const matchesLabel = rawLabel.toLowerCase().includes(term);
      const matchesSymbol = Array.isArray(s.trades) && s.trades.some(t => String(t?.symbol || '').toUpperCase().includes(termUpper));
      const matchesId = String(s.id || '').toLowerCase().includes(term);
      if (!matchesLabel && !matchesSymbol && !matchesId) continue;
    }

    modeMatched.push(s);
    const tradeCount = Array.isArray(s.trades) ? s.trades.length : 0;
    const isEmpty = tradeCount === 0;
    if (hideEmptySessions && isEmpty) {
      hiddenEmptyCount++;
      continue;
    }
    visible.push(s);
  }

  return {
    visibleSessions: visible,
    modeMatchedSessions: modeMatched,
    hiddenEmptyCount,
  };
}

/**
 * Picks the most readable periodic bucket granularity for a backtest horizon in days.
 */
export function resolveDefaultBacktestPeriodicTimeframe(days = 14) {
  const n = Number(days);
  if (!Number.isFinite(n) || n <= 7) return '7D';
  if (n <= 14) return '14D';
  if (n <= 35) return '4W';
  if (n <= 190) return '6M';
  return '1Y';
}

/**
 * Anchors periodic buckets to the end of the simulated backtest window so saved / historical runs
 * populate bars accurately instead of drifting past Date.now().
 */
export function resolveBacktestPeriodicAnchorTs(trades = [], equityCurve = [], fallbackNow = Date.now()) {
  let maxTs = 0;
  if (Array.isArray(trades)) {
    for (let i = 0; i < trades.length; i++) {
      const ts = getTradeExitMs(trades[i]);
      if (ts > maxTs) maxTs = ts;
    }
  }
  if (maxTs <= 0 && Array.isArray(equityCurve) && equityCurve.length > 0) {
    for (let i = equityCurve.length - 1; i >= 0; i--) {
      const pt = equityCurve[i];
      const raw = pt?.ts ?? pt?.time ?? pt?.timestamp ?? 0;
      const parsed = typeof raw === 'number' ? raw : Date.parse(String(raw));
      if (Number.isFinite(parsed) && parsed > 0) {
        maxTs = parsed < 1e12 ? parsed * 1000 : parsed;
        break;
      }
    }
  }
  return maxTs > 0 ? maxTs : fallbackNow;
}

const AXIS_MONTH_SHORT = Object.freeze(['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']);
const AXIS_WEEKDAY_SHORT = Object.freeze(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']);

/**
 * Formats a Y-axis USD tick into a compact, non-truncating signed string
 * (e.g. "+$1.5k", "-$400", "+$2.50", "$0").
 */
export function formatCompactAxisUSD(value, step = 1) {
  const n = Number(value);
  if (!Number.isFinite(n) || Math.abs(n) < 1e-9) return '$0';
  const sign = n > 0 ? '+' : '-';
  const abs = Math.abs(n);

  if (abs >= 1_000_000) {
    const scaled = abs / 1_000_000;
    const str = scaled >= 100
      ? String(Math.round(scaled))
      : scaled.toFixed(2).replace(/\.?0+$/, '');
    return `${sign}$${str}M`;
  }
  if (abs >= 1_000) {
    const scaled = abs / 1_000;
    const str = scaled >= 100
      ? String(Math.round(scaled))
      : scaled.toFixed(2).replace(/\.?0+$/, '');
    return `${sign}$${str}k`;
  }

  const roundedMicro = Math.round(abs * 1e6) / 1e6;
  const isWhole = Number.isInteger(roundedMicro);
  if (isWhole && step >= 1) {
    return `${sign}$${Math.round(abs)}`;
  }
  if (isWhole && abs >= 1) {
    return `${sign}$${Math.round(abs)}`;
  }
  return `${sign}$${abs.toFixed(2)}`;
}

function resolveNiceAxisStep(roughStep) {
  const safe = Math.max(Number(roughStep) || 0, 1e-4);
  const exp = Math.floor(Math.log10(safe));
  const mag = Math.pow(10, exp);
  const norm = safe / mag;
  const niceNorm = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
  return niceNorm * mag;
}

/**
 * Computes a clean signed zero-baseline Y-axis scale (3–5 evenly spaced nice ticks,
 * always anchored on $0) for Periodic Performance diverging bars.
 */
export function computePeriodicYAxisScale(buckets = []) {
  let rawMax = 0;
  let rawMin = 0;

  if (Array.isArray(buckets)) {
    for (let i = 0; i < buckets.length; i++) {
      const val = Number(buckets[i]?.pnl || 0);
      if (!Number.isFinite(val)) continue;
      if (val > rawMax) rawMax = val;
      if (val < rawMin) rawMin = val;
    }
  }

  if (rawMax === 0 && rawMin === 0) {
    return {
      min: 0,
      max: 100,
      span: 100,
      step: 50,
      zeroPctFromTop: 100,
      isAllZero: true,
      ticks: [
        { value: 100, pctFromTop: 0, label: '+$100', isZero: false },
        { value: 50, pctFromTop: 50, label: '+$50', isZero: false },
        { value: 0, pctFromTop: 100, label: '$0', isZero: true },
      ],
    };
  }

  const rawSpan = Math.max(rawMax - rawMin, 1e-4);
  let step = resolveNiceAxisStep(rawSpan / 3);
  let max = rawMax > 0 ? Math.ceil((rawMax - 1e-9) / step) * step : 0;
  let min = rawMin < 0 ? -Math.ceil((Math.abs(rawMin) - 1e-9) / step) * step : 0;
  let stepsCount = Math.round((max - min) / step);

  for (let guard = 0; guard < 4 && stepsCount > 4; guard++) {
    step = resolveNiceAxisStep(step * 1.15);
    max = rawMax > 0 ? Math.ceil((rawMax - 1e-9) / step) * step : 0;
    min = rawMin < 0 ? -Math.ceil((Math.abs(rawMin) - 1e-9) / step) * step : 0;
    stepsCount = Math.round((max - min) / step);
  }

  if (stepsCount < 2) {
    step = step / 2;
    max = rawMax > 0 ? Math.ceil((rawMax - 1e-9) / step) * step : 0;
    min = rawMin < 0 ? -Math.ceil((Math.abs(rawMin) - 1e-9) / step) * step : 0;
    stepsCount = Math.max(2, Math.round((max - min) / step));
  }

  const span = Math.max(max - min, 1e-6);
  const ticks = [];
  for (let k = stepsCount; k >= 0; k--) {
    const rawVal = min + k * step;
    const val = Math.abs(rawVal) < step * 1e-6 ? 0 : Number(rawVal.toFixed(6));
    const pctFromTop = Math.min(100, Math.max(0, ((max - val) / span) * 100));
    ticks.push({
      value: val,
      pctFromTop,
      label: formatCompactAxisUSD(val, step),
      isZero: val === 0,
    });
  }

  const zeroPctFromTop = Math.min(100, Math.max(0, (max / span) * 100));
  return {
    min,
    max,
    span,
    step,
    zeroPctFromTop,
    isAllZero: false,
    ticks,
  };
}

/**
 * Builds a two-tier grouped X-axis layout for Periodic Performance charts:
 * - Left axis unit ("Day" | "Wk" | "Mo")
 * - Compact primary ticks ("19", "20" / "1", "2", "3", "4" / "Jul", "Aug")
 * - Proportional contiguous parent group spans (Months for Day/Wk, Years for Mo)
 */
export function buildPeriodicXAxisLayout(buckets = [], timeframe = '7D') {
  const safeBuckets = Array.isArray(buckets) ? buckets : [];
  const kind = (timeframe === '7D' || timeframe === '14D')
    ? 'day'
    : (timeframe === '4W' || timeframe === '8W')
      ? 'week'
      : 'month';
  const axisUnit = kind === 'day' ? 'Day' : kind === 'week' ? 'Wk' : 'Mo';

  if (safeBuckets.length === 0) {
    return { kind, axisUnit, ticks: [], groups: [] };
  }

  const yearsSet = new Set();
  for (let i = 0; i < safeBuckets.length; i++) {
    const ms = Number(safeBuckets[i]?.startMs);
    if (Number.isFinite(ms) && ms > 0) {
      yearsSet.add(new Date(ms).getFullYear());
    }
  }
  const hasMultiYear = yearsSet.size > 1;

  const rawEntries = safeBuckets.map((b, idx) => {
    const startMs = Number(b?.startMs);
    const endMs = Number(b?.endMs);
    const startD = Number.isFinite(startMs) && startMs > 0 ? new Date(startMs) : new Date();
    const endD = Number.isFinite(endMs) && endMs > 0 ? new Date(endMs) : startD;

    if (kind === 'day') {
      const monthShort = AXIS_MONTH_SHORT[startD.getMonth()];
      const dayNum = startD.getDate();
      const shortYear = String(startD.getFullYear()).slice(-2);
      return {
        id: b?.id || `day-${idx}`,
        tickLabel: String(dayNum),
        compactTickLabel: String(dayNum),
        groupKey: `${startD.getFullYear()}-${startD.getMonth()}`,
        groupBaseLabel: hasMultiYear ? `${monthShort} '${shortYear}` : monthShort,
        fullYear: startD.getFullYear(),
        detailTitle: `${monthShort} ${dayNum}`,
        detailSub: AXIS_WEEKDAY_SHORT[startD.getDay()],
      };
    }

    if (kind === 'week') {
      const startMonth = AXIS_MONTH_SHORT[startD.getMonth()];
      const endMonth = AXIS_MONTH_SHORT[endD.getMonth()];
      const shortYear = String(startD.getFullYear()).slice(-2);
      const rangeStr = startD.getMonth() === endD.getMonth()
        ? `${startMonth} ${startD.getDate()}–${endD.getDate()}`
        : `${startMonth} ${startD.getDate()}–${endMonth} ${endD.getDate()}`;
      return {
        id: b?.id || `week-${idx}`,
        tickLabel: String(idx + 1),
        compactTickLabel: String(idx + 1),
        groupKey: `${startD.getFullYear()}-${startD.getMonth()}`,
        groupBaseLabel: hasMultiYear ? `${startMonth} '${shortYear}` : startMonth,
        fullYear: startD.getFullYear(),
        detailTitle: `Wk ${idx + 1}`,
        detailSub: rangeStr,
      };
    }

    const monthShort = AXIS_MONTH_SHORT[startD.getMonth()];
    return {
      id: b?.id || `month-${idx}`,
      tickLabel: monthShort,
      compactTickLabel: safeBuckets.length >= 12 ? monthShort[0] : monthShort,
      groupKey: String(startD.getFullYear()),
      groupBaseLabel: String(startD.getFullYear()),
      fullYear: startD.getFullYear(),
      detailTitle: monthShort,
      detailSub: String(startD.getFullYear()),
    };
  });

  // Merge contiguous buckets sharing the same parent groupKey
  const groups = [];
  const groupStartSet = new Set();
  for (let i = 0; i < rawEntries.length; i++) {
    const entry = rawEntries[i];
    const prev = groups[groups.length - 1];
    if (prev && prev.key === entry.groupKey) {
      prev.count += 1;
    } else {
      groupStartSet.add(i);
      groups.push({
        key: entry.groupKey,
        label: entry.groupBaseLabel,
        fullYear: entry.fullYear,
        startIdx: i,
        count: 1,
      });
    }
  }

  // If Day/Wk sits inside a single month, display "Dec 2026" for full date context
  if (kind !== 'month' && groups.length === 1 && !hasMultiYear) {
    groups[0].label = `${groups[0].label} ${groups[0].fullYear}`;
  }

  const ticks = rawEntries.map((entry, idx) => {
    const isEdge = idx === 0 || idx === rawEntries.length - 1;
    const isGroupBoundary = groupStartSet.has(idx);
    // On dense daily views (14D), allow ultra-narrow screens (< sm) to thin odd interior ticks
    const hideOnCompact = kind === 'day' && rawEntries.length >= 12 && !isEdge && !isGroupBoundary && (idx % 2 === 1);
    return {
      id: entry.id,
      tickLabel: entry.tickLabel,
      compactTickLabel: entry.compactTickLabel,
      isGroupStart: isGroupBoundary && idx > 0,
      hideOnCompact,
      detailTitle: entry.detailTitle,
      detailSub: entry.detailSub,
    };
  });

  return {
    kind,
    axisUnit,
    ticks,
    groups: groups.map(({ key, label, startIdx, count }) => ({ key, label, startIdx, count })),
  };
}



