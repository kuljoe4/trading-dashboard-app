import { formatCompactAxisUSD } from './periodicPerformance.js';

const MONTH_SHORT = Object.freeze(['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']);

/**
 * Picks a human-friendly "nice" step size (1, 2, 2.5, 5 × 10^n).
 */
export function resolveNiceStep(roughStep) {
  const safe = Math.max(Number(roughStep) || 0, 1e-4);
  const exp = Math.floor(Math.log10(safe));
  const mag = Math.pow(10, exp);
  const norm = safe / mag;
  const niceNorm = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
  return niceNorm * mag;
}

/**
 * Formats a compact, non-truncating Y-axis tick for USD, R-multiples, Profit Factor, or Percentages.
 */
export function formatCompactAxisValue(value, { unit = 'usd', step = 1, signed = true } = {}) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '0';
  const isZero = Math.abs(n) < 1e-9;

  if (unit === 'usd') {
    return formatCompactAxisUSD(isZero ? 0 : n, step);
  }

  if (unit === 'r') {
    if (isZero) return '0R';
    const sign = n > 0 ? (signed ? '+' : '') : '-';
    const abs = Math.abs(n);
    const str = abs >= 100
      ? String(Math.round(abs))
      : Number(abs.toFixed(2)).toString();
    return `${sign}${str}R`;
  }

  if (unit === 'pct') {
    const rounded = step < 1 ? Number(n.toFixed(1)) : Math.round(n);
    return `${rounded}%`;
  }

  if (unit === 'pf') {
    if (isZero) return '0';
    const abs = Math.abs(n);
    const str = abs >= 100
      ? String(Math.round(abs))
      : Number(abs.toFixed(2)).toString();
    return n < 0 ? `-${str}` : str;
  }

  return isZero ? '0' : Number(n.toFixed(2)).toString();
}

/**
 * Computes 3–5 evenly spaced nice-number Y-axis ticks positioned within an existing
 * linear [min, max] coordinate range (e.g. EquityCurve, HitRateTrend, RrOptimizationChart).
 */
export function computeLinearYAxisTicks({
  min = 0,
  max = 100,
  unit = 'usd',
  signed = true,
  targetSteps = 3,
} = {}) {
  const lo = Number.isFinite(Number(min)) ? Number(min) : 0;
  const hi = Number.isFinite(Number(max)) ? Number(max) : 100;
  const span = hi - lo;
  if (span <= 1e-9) {
    return {
      step: 1,
      ticks: [{ value: lo, pctFromTop: 50, label: formatCompactAxisValue(lo, { unit, step: 1, signed }), isZero: Math.abs(lo) < 1e-9 }],
    };
  }

  let step = resolveNiceStep(span / Math.max(2, targetSteps));
  const buildForStep = (s) => {
    const startIdx = Math.ceil((lo - s * 1e-6) / s);
    const endIdx = Math.floor((hi + s * 1e-6) / s);
    const list = [];
    for (let k = endIdx; k >= startIdx; k--) {
      const raw = k * s;
      const val = Math.abs(raw) < s * 1e-6 ? 0 : Number(raw.toFixed(6));
      if (val < lo - s * 1e-5 || val > hi + s * 1e-5) continue;
      const pctFromTop = Math.min(100, Math.max(0, ((hi - val) / span) * 100));
      list.push({
        value: val,
        pctFromTop,
        label: formatCompactAxisValue(val, { unit, step: s, signed }),
        isZero: val === 0,
      });
    }
    return list;
  };

  let ticks = buildForStep(step);
  for (let guard = 0; guard < 3 && ticks.length > 5; guard++) {
    step = resolveNiceStep(step * 1.2);
    ticks = buildForStep(step);
  }
  if (ticks.length < 2) {
    step = resolveNiceStep(span / 4);
    ticks = buildForStep(step);
  }
  if (ticks.length === 0) {
    ticks = [
      { value: hi, pctFromTop: 0, label: formatCompactAxisValue(hi, { unit, step, signed }), isZero: Math.abs(hi) < 1e-9 },
      { value: lo, pctFromTop: 100, label: formatCompactAxisValue(lo, { unit, step, signed }), isZero: Math.abs(lo) < 1e-9 },
    ];
  }

  return { step, ticks };
}

/**
 * Computes a signed zero-baseline Y-axis scale for diverging bar charts (supports USD or Avg R).
 */
export function computeDivergingYAxisScale(values = [], { unit = 'usd' } = {}) {
  let rawMax = 0;
  let rawMin = 0;

  if (Array.isArray(values)) {
    for (let i = 0; i < values.length; i++) {
      const v = Number(values[i] || 0);
      if (!Number.isFinite(v)) continue;
      if (v > rawMax) rawMax = v;
      if (v < rawMin) rawMin = v;
    }
  }

  if (rawMax === 0 && rawMin === 0) {
    const fallbackMax = unit === 'r' ? 1 : 100;
    const fallbackStep = fallbackMax / 2;
    return {
      min: 0,
      max: fallbackMax,
      span: fallbackMax,
      step: fallbackStep,
      zeroPctFromTop: 100,
      isAllZero: true,
      ticks: [
        { value: fallbackMax, pctFromTop: 0, label: formatCompactAxisValue(fallbackMax, { unit, step: fallbackStep }), isZero: false },
        { value: fallbackStep, pctFromTop: 50, label: formatCompactAxisValue(fallbackStep, { unit, step: fallbackStep }), isZero: false },
        { value: 0, pctFromTop: 100, label: formatCompactAxisValue(0, { unit, step: fallbackStep }), isZero: true },
      ],
    };
  }

  const rawSpan = Math.max(rawMax - rawMin, 1e-4);
  let step = resolveNiceStep(rawSpan / 3);
  let max = rawMax > 0 ? Math.ceil((rawMax - 1e-9) / step) * step : 0;
  let min = rawMin < 0 ? -Math.ceil((Math.abs(rawMin) - 1e-9) / step) * step : 0;
  let stepsCount = Math.round((max - min) / step);

  for (let guard = 0; guard < 4 && stepsCount > 4; guard++) {
    step = resolveNiceStep(step * 1.15);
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
      label: formatCompactAxisValue(val, { unit, step }),
      isZero: val === 0,
    });
  }

  return {
    min,
    max,
    span,
    step,
    zeroPctFromTop: Math.min(100, Math.max(0, (max / span) * 100)),
    isAllZero: false,
    ticks,
  };
}

function parsePointTimestampMs(pt) {
  if (!pt || typeof pt !== 'object') return 0;
  const raw = pt.ts ?? pt.time ?? pt.timestamp ?? pt.exit_ts_ms ?? pt.exit_ts ?? 0;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw < 1e12 ? raw * 1000 : raw;
  }
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return 0;
}

/**
 * Builds a two-tier grouped X-axis (unit + evenly spaced ticks + proportional parent groups)
 * for continuous time/trade curves like EquityCurve and HitRateTrend.
 */
export function buildSeriesXAxisLayout(points = [], { maxTicks = 5, preferTradeIndex = false } = {}) {
  const safePts = Array.isArray(points) ? points : [];
  const len = safePts.length;
  if (len < 2) {
    return { axisUnit: 'Trd', ticks: [], groups: [] };
  }

  const timestamps = safePts.map(parsePointTimestampMs);
  const firstValidTs = timestamps.find((t) => t > 0) || 0;
  let lastValidTs = 0;
  for (let i = len - 1; i >= 0; i--) {
    if (timestamps[i] > 0) {
      lastValidTs = timestamps[i];
      break;
    }
  }
  const hasUsableTime = !preferTradeIndex && firstValidTs > 0 && lastValidTs > firstValidTs;
  const spanMs = hasUsableTime ? lastValidTs - firstValidTs : 0;

  const tickCount = Math.min(maxTicks, Math.max(2, len));
  const indices = [];
  for (let i = 0; i < tickCount; i++) {
    const idx = Math.round((i / (tickCount - 1)) * (len - 1));
    if (indices.length === 0 || indices[indices.length - 1] !== idx) {
      indices.push(idx);
    }
  }

  if (!hasUsableTime) {
    const ticks = indices.map((idx, pos) => {
      const pt = safePts[idx];
      const seqNum = typeof pt?.tradeIndex === 'number'
        ? pt.tradeIndex
        : (typeof pt?.cumTrades === 'number' && pt.cumTrades > 0 ? pt.cumTrades : idx + 1);
      return {
        key: `trd-${idx}`,
        xPct: typeof pt?.x === 'number' ? pt.x : (idx / (len - 1)) * 100,
        label: `#${seqNum}`,
        align: pos === 0 ? 'start' : pos === indices.length - 1 ? 'end' : 'center',
      };
    });
    return {
      axisUnit: 'Trd',
      ticks,
      groups: [{ key: 'trade-seq', label: `${ticks[ticks.length - 1]?.label || ''} closed trades`, startPct: 0, widthPct: 100 }],
    };
  }

  const DAY_MS = 86_400_000;
  const kind = spanMs <= 1.5 * DAY_MS ? 'time' : spanMs <= 65 * DAY_MS ? 'day' : 'month';
  const axisUnit = kind === 'time' ? 'Time' : kind === 'day' ? 'Day' : 'Mo';

  const startYear = new Date(firstValidTs).getFullYear();
  const endYear = new Date(lastValidTs).getFullYear();
  const hasMultiYear = startYear !== endYear;

  const ticks = indices.map((idx, pos) => {
    const ts = timestamps[idx] || (firstValidTs + (idx / (len - 1)) * spanMs);
    const d = new Date(ts);
    let label = '';
    if (kind === 'time') {
      label = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    } else if (kind === 'day') {
      label = String(d.getDate());
    } else {
      label = MONTH_SHORT[d.getMonth()];
    }
    return {
      key: `ts-${idx}`,
      xPct: typeof safePts[idx]?.x === 'number' ? safePts[idx].x : (idx / (len - 1)) * 100,
      label,
      align: pos === 0 ? 'start' : pos === indices.length - 1 ? 'end' : 'center',
    };
  });

  // Build proportional parent groups across all points
  const groups = [];
  for (let i = 0; i < len; i++) {
    const ts = timestamps[i] || (firstValidTs + (i / (len - 1)) * spanMs);
    const d = new Date(ts);
    const xPct = typeof safePts[i]?.x === 'number' ? safePts[i].x : (i / (len - 1)) * 100;

    let key;
    let label;
    if (kind === 'time') {
      key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
      label = `${MONTH_SHORT[d.getMonth()]} ${d.getDate()}`;
    } else if (kind === 'day') {
      key = `${d.getFullYear()}-${d.getMonth()}`;
      const m = MONTH_SHORT[d.getMonth()];
      label = hasMultiYear ? `${m} '${String(d.getFullYear()).slice(-2)}` : m;
    } else {
      key = String(d.getFullYear());
      label = String(d.getFullYear());
    }

    const prev = groups[groups.length - 1];
    if (prev && prev.key === key) {
      prev.endPct = xPct;
      prev.count += 1;
    } else {
      if (prev) prev.endPct = xPct;
      groups.push({
        key,
        label,
        fullYear: d.getFullYear(),
        startPct: groups.length === 0 ? 0 : xPct,
        endPct: xPct,
        count: 1,
      });
    }
  }
  if (groups.length > 0) {
    groups[groups.length - 1].endPct = 100;
    if (groups.length === 1 && kind !== 'month' && !hasMultiYear) {
      groups[0].label = `${groups[0].label} ${groups[0].fullYear}`;
    }
  }

  return {
    axisUnit,
    ticks,
    groups: groups.map((g) => ({
      key: g.key,
      label: g.label,
      startPct: g.startPct,
      widthPct: Math.max(0, g.endPct - g.startPct),
    })).filter((g) => g.widthPct > 0.5),
  };
}

/**
 * Day-part groupings for the 24-hour Time-of-Day performance chart.
 */
export const TOD_HOUR_GROUPS = Object.freeze([
  { key: 'night', label: 'Night', shortLabel: 'Night', startHour: 0, endHour: 5, count: 6 },
  { key: 'morning', label: 'Morning', shortLabel: 'Morn', startHour: 6, endHour: 11, count: 6 },
  { key: 'afternoon', label: 'Afternoon', shortLabel: 'Aftn', startHour: 12, endHour: 17, count: 6 },
  { key: 'evening', label: 'Evening', shortLabel: 'Eve', startHour: 18, endHour: 23, count: 6 },
]);
