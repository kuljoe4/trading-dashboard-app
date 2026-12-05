import { CONFIG_LIMITS } from '../constants/configLimits.js';

export const MIN_TUNING_SAMPLE = 6;

export const MAX_OPEN_TRADES_LIMITS = {
  MIN: CONFIG_LIMITS.MAX_OPEN_TRADES_MIN ?? 1,
  MAX: 50,
  DEFAULT: CONFIG_LIMITS.MAX_OPEN_TRADES_DEFAULT ?? 5,
  AUTO_MIN_LO: 1,
  AUTO_MIN_HI: 20,
  AUTO_MAX_LO: 1,
  AUTO_MAX_HI: 50,
  STEP_MIN: 1,
  STEP_MAX: 5,
};

export const ALLOWED_SLOT_CONFIG_FIELDS = [
  'max_open_trades',
  'auto_adjust_max_trades_enabled',
  'auto_adjust_max_trades_min',
  'auto_adjust_max_trades_max',
  'auto_adjust_max_trades_step',
];

export const ALLOWED_TUNE_CONFIG_FIELDS = [
  'tp_ratio',
  'live_rr_sequence',
  'exit_rr_sequence',
  'trailing_stop_enabled',
  'trailing_stop_type',
  'trailing_stop_rr',
  'trailing_activation_rr',
  'trailing_stop_distance_pct',
  'min_trade_interval_min',
  'max_open_trades_per_symbol',
  'release_risk_on_est_pnl_be',
  'release_risk_est_pnl_mode',
  'release_risk_est_pnl_min_rr',
];

const TERMINAL_EXCLUDE = new Set(['OPEN', 'ENTRY_FAILED', 'CANCELLED', 'REJECTED']);

const clamp = (val, min, max) => Math.min(max, Math.max(min, val));
const round2 = (val) => Math.round((Number(val) || 0) * 100) / 100;
const roundQuarter = (val) => Math.round((Number(val) || 0) * 4) / 4;
const floorQuarter = (val) => Math.floor((Number(val) || 0) * 4) / 4;
const clampInt = (val, min, max, fallback) => {
  const n = Math.round(Number(val));
  if (!Number.isFinite(n)) return fallback;
  return clamp(n, min, max);
};

function sanitizeRrSequencePair(rawLive, rawExit) {
  if (!Array.isArray(rawLive) || !Array.isArray(rawExit)) return null;
  if (rawLive.length === 0 || rawLive.length > 10 || rawLive.length !== rawExit.length) return null;
  const live = [];
  const exit = [];
  for (let i = 0; i < rawLive.length; i++) {
    const lv = Number(rawLive[i]);
    const ev = Number(rawExit[i]);
    if (!Number.isFinite(lv) || !Number.isFinite(ev)) return null;
    const cleanLv = clamp(round2(lv), 0.25, 50);
    if (i > 0 && cleanLv <= live[i - 1]) return null;
    const maxExit = round2(cleanLv - 0.1);
    const cleanEv = clamp(round2(ev), -0.5, maxExit);
    if (i > 0 && cleanEv < exit[i - 1]) return null;
    live.push(cleanLv);
    exit.push(cleanEv);
  }
  return { live_rr_sequence: live, exit_rr_sequence: exit };
}

function formatRrSeqCompact(seq = []) {
  return `${seq.map((v) => String(Number(Number(v).toFixed(2)))).join('/')}R`;
}

function formatRrSeqList(seq = []) {
  return seq.map((v) => `${Number(Number(v).toFixed(2))}R`).join(', ');
}

function percentileOf(sortedNums, p) {
  if (!sortedNums || sortedNums.length === 0) return null;
  if (sortedNums.length === 1) return sortedNums[0];
  const idx = clamp(p, 0, 1) * (sortedNums.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sortedNums[lo];
  const weight = idx - lo;
  return sortedNums[lo] * (1 - weight) + sortedNums[hi] * weight;
}

function parseTsMs(ts, precomputedMs) {
  if (Number.isFinite(precomputedMs) && precomputedMs > 0) return precomputedMs;
  if (typeof ts === 'number' && Number.isFinite(ts) && ts > 0) return ts;
  if (typeof ts === 'string' && ts) {
    const parsed = Date.parse(ts);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  if (ts instanceof Date) {
    const ms = ts.getTime();
    if (Number.isFinite(ms) && ms > 0) return ms;
  }
  return 0;
}

function extractNormalizedTrade(t, fallbackTargetR = 2.0) {
  if (!t || typeof t !== 'object') return null;
  const status = String(t.status || 'CLOSED').toUpperCase();
  if (TERMINAL_EXCLUDE.has(status)) return null;

  const pnl = Number(t.pnl);
  if (!Number.isFinite(pnl)) return null;

  const entryPrice = Number(t.entry_price ?? 0);
  const initialSl = Number(t.initial_sl ?? t.sl_price ?? 0);
  const qty = Number(t.qty ?? t.quantity ?? 0);
  const riskPerUnit = entryPrice > 0 && initialSl > 0 ? Math.abs(entryPrice - initialSl) : 0;

  let initialRiskUsdt = Number(t.initial_risk_usdt ?? 0);
  if (!Number.isFinite(initialRiskUsdt) || initialRiskUsdt <= 0) {
    if (riskPerUnit > 0 && qty > 0) {
      initialRiskUsdt = riskPerUnit * qty;
    } else {
      const fallbackRisk = Number(t.risk_usdt ?? 0);
      initialRiskUsdt = Number.isFinite(fallbackRisk) && fallbackRisk > 0 ? fallbackRisk : 0;
    }
  }

  let exitR = Number(t.exit_rr ?? t.rr);
  if (!Number.isFinite(exitR) || (exitR === 0 && pnl !== 0 && initialRiskUsdt > 0)) {
    exitR = initialRiskUsdt > 0 ? pnl / initialRiskUsdt : (pnl > 0 ? 1 : pnl < 0 ? -1 : 0);
  }
  exitR = clamp(exitR, -10, 25);

  const rawMinRr = Number(t.min_rr_achieved ?? t.min_rr);
  const isSlClosure = status === 'CLOSED_SL' || String(t.exit_reason || '').toUpperCase().includes('SL');
  let maeR = 0;
  if (Number.isFinite(rawMinRr) && rawMinRr < 0) {
    maeR = Math.abs(rawMinRr);
  } else if (pnl < 0 && isSlClosure) {
    maeR = Math.max(Math.abs(exitR), 1.0);
  } else if (exitR < 0) {
    maeR = Math.abs(exitR);
  }
  maeR = clamp(maeR, 0, 10);

  const rawMaxRr = Number(t.max_rr_achieved ?? t.max_rr);
  const hasExplicitMfe = Number.isFinite(rawMaxRr) && rawMaxRr > 0;
  const mfeR = clamp(
    Math.max(0, Number.isFinite(rawMaxRr) ? rawMaxRr : 0, exitR > 0 ? exitR : 0),
    0,
    25
  );

  let targetR = Number(t.tp_ratio ?? t.strategy_config?.tp_ratio);
  if (!Number.isFinite(targetR) || targetR <= 0) {
    const tpPrice = Number(t.tp ?? t.tp_price ?? 0);
    if (tpPrice > 0 && entryPrice > 0 && riskPerUnit > 0) {
      targetR = Math.abs(tpPrice - entryPrice) / riskPerUnit;
    } else {
      targetR = fallbackTargetR;
    }
  }
  targetR = clamp(targetR, CONFIG_LIMITS.TP_RATIO_MIN ?? 0.1, 10);

  const entryMs = parseTsMs(t.entry_ts ?? t.timestamp ?? t.createdAt, t.entry_ts_ms);
  const exitMs = parseTsMs(t.exit_ts ?? t.closed_at, t.exit_ts_ms);
  const hasInterval = entryMs > 0 && exitMs > entryMs;
  const durationMs = hasInterval ? exitMs - entryMs : null;

  const isWin = pnl > 0;
  const isLoss = pnl < 0;
  const exitReasonUpper = String(t.exit_reason || '').toUpperCase();
  const reachedBreakeven =
    isWin ||
    exitR >= -0.05 ||
    mfeR >= 0.8 ||
    Boolean(t.breakeven_hit || t.sl_ratcheted || exitReasonUpper.includes('BE') || exitReasonUpper.includes('TRAIL'));

  const symbol = String(t.symbol || 'UNKNOWN').trim().toUpperCase() || 'UNKNOWN';

  return {
    symbol,
    pnl,
    exitR,
    maeR,
    mfeR,
    hasExplicitMfe,
    targetR,
    entryMs,
    exitMs,
    hasInterval,
    durationMs,
    isWin,
    isLoss,
    reachedBreakeven,
  };
}

/**
 * Exact O(N log N) sweep-line concurrency analyzer over trade [entryMs, exitMs] intervals.
 * Tracks peak concurrent slots, time-weighted average concurrency, cap saturation rate,
 * solo vs. overlapping performance split, and same-symbol overlapping trades.
 */
function analyzeConcurrencySweep(samples, currentMaxOpenTrades) {
  const intervalSamples = samples.filter((s) => s.hasInterval);
  const hasIntervalData = intervalSamples.length >= 2;
  if (!hasIntervalData) {
    return {
      hasIntervalData: false,
      evaluatedIntervals: intervalSamples.length,
      peakConcurrentTrades: intervalSamples.length,
      avgConcurrentTrades: intervalSamples.length > 0 ? 1 : 0,
      capHitCount: 0,
      capHitPct: 0,
      soloCount: samples.length,
      soloWinRate: samples.length > 0 ? (samples.filter((s) => s.isWin).length / samples.length) * 100 : 0,
      soloAvgR: samples.length > 0 ? samples.reduce((acc, s) => acc + s.exitR, 0) / samples.length : 0,
      overlapCount: 0,
      overlapWinRate: 0,
      overlapAvgR: 0,
      sameSymbolOverlapCount: 0,
      sameSymbolOverlapAvgR: 0,
    };
  }

  // Events: exit (-1) sorts before entry (+1) at equal timestamp so sequential trades don't falsely overlap
  const events = [];
  for (let i = 0; i < intervalSamples.length; i++) {
    const s = intervalSamples[i];
    events.push({ ts: s.entryMs, delta: 1, idx: i });
    events.push({ ts: s.exitMs, delta: -1, idx: i });
  }
  events.sort((a, b) => (a.ts !== b.ts ? a.ts - b.ts : a.delta - b.delta));

  const activeSet = new Set();
  const activeBySymbol = new Map();
  const maxConcForTrade = new Array(intervalSamples.length).fill(1);
  const maxSymConcForTrade = new Array(intervalSamples.length).fill(1);

  let peakConcurrentTrades = 0;
  let weightedConcMs = 0;
  let activeTotalMs = 0;
  let prevTs = events[0].ts;

  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    const dt = ev.ts - prevTs;
    if (dt > 0 && activeSet.size > 0) {
      weightedConcMs += activeSet.size * dt;
      activeTotalMs += dt;
    }
    prevTs = ev.ts;

    const trade = intervalSamples[ev.idx];
    if (ev.delta === 1) {
      activeSet.add(ev.idx);
      let symSet = activeBySymbol.get(trade.symbol);
      if (!symSet) {
        symSet = new Set();
        activeBySymbol.set(trade.symbol, symSet);
      }
      symSet.add(ev.idx);

      const curTotal = activeSet.size;
      if (curTotal > peakConcurrentTrades) peakConcurrentTrades = curTotal;
      for (const activeIdx of activeSet) {
        if (curTotal > maxConcForTrade[activeIdx]) {
          maxConcForTrade[activeIdx] = curTotal;
        }
      }
      const curSym = symSet.size;
      if (curSym > 1) {
        for (const symIdx of symSet) {
          if (curSym > maxSymConcForTrade[symIdx]) {
            maxSymConcForTrade[symIdx] = curSym;
          }
        }
      }
    } else {
      activeSet.delete(ev.idx);
      const symSet = activeBySymbol.get(trade.symbol);
      if (symSet) {
        symSet.delete(ev.idx);
        if (symSet.size === 0) activeBySymbol.delete(trade.symbol);
      }
    }
  }

  let capHitCount = 0;
  let soloCount = 0;
  let soloWins = 0;
  let soloRSum = 0;
  let overlapCount = 0;
  let overlapWins = 0;
  let overlapRSum = 0;
  let sameSymbolOverlapCount = 0;
  let sameSymbolOverlapRSum = 0;

  for (let i = 0; i < intervalSamples.length; i++) {
    const s = intervalSamples[i];
    const conc = maxConcForTrade[i];
    if (conc >= currentMaxOpenTrades) capHitCount += 1;
    if (conc <= 1) {
      soloCount += 1;
      if (s.isWin) soloWins += 1;
      soloRSum += s.exitR;
    } else {
      overlapCount += 1;
      if (s.isWin) overlapWins += 1;
      overlapRSum += s.exitR;
    }
    if (maxSymConcForTrade[i] >= 2) {
      sameSymbolOverlapCount += 1;
      sameSymbolOverlapRSum += s.exitR;
    }
  }

  return {
    hasIntervalData: true,
    evaluatedIntervals: intervalSamples.length,
    peakConcurrentTrades,
    avgConcurrentTrades: activeTotalMs > 0 ? round2(weightedConcMs / activeTotalMs) : 1,
    capHitCount,
    capHitPct: round2((capHitCount / intervalSamples.length) * 100),
    soloCount,
    soloWinRate: soloCount > 0 ? round2((soloWins / soloCount) * 100) : 0,
    soloAvgR: soloCount > 0 ? round2(soloRSum / soloCount) : 0,
    overlapCount,
    overlapWinRate: overlapCount > 0 ? round2((overlapWins / overlapCount) * 100) : 0,
    overlapAvgR: overlapCount > 0 ? round2(overlapRSum / overlapCount) : 0,
    sameSymbolOverlapCount,
    sameSymbolOverlapAvgR: sameSymbolOverlapCount > 0 ? round2(sameSymbolOverlapRSum / sameSymbolOverlapCount) : 0,
  };
}

/**
 * Extracts current strategy slot & auto-adjust defaults cleanly from a config object.
 */
export function resolveCurrentSlotConfig(strategyCfg = {}) {
  const currentMaxOpenTrades = clampInt(
    strategyCfg?.max_open_trades,
    MAX_OPEN_TRADES_LIMITS.MIN,
    MAX_OPEN_TRADES_LIMITS.MAX,
    MAX_OPEN_TRADES_LIMITS.DEFAULT
  );
  const autoEnabled = Boolean(strategyCfg?.auto_adjust_max_trades_enabled);
  const autoMin = clampInt(
    strategyCfg?.auto_adjust_max_trades_min,
    MAX_OPEN_TRADES_LIMITS.AUTO_MIN_LO,
    MAX_OPEN_TRADES_LIMITS.AUTO_MIN_HI,
    Math.min(1, currentMaxOpenTrades)
  );
  const autoMax = clampInt(
    strategyCfg?.auto_adjust_max_trades_max,
    Math.max(autoMin, MAX_OPEN_TRADES_LIMITS.AUTO_MAX_LO),
    MAX_OPEN_TRADES_LIMITS.AUTO_MAX_HI,
    Math.max(currentMaxOpenTrades + 2, 5)
  );
  const autoStep = clampInt(
    strategyCfg?.auto_adjust_max_trades_step,
    MAX_OPEN_TRADES_LIMITS.STEP_MIN,
    MAX_OPEN_TRADES_LIMITS.STEP_MAX,
    1
  );

  const riskPct = Number(strategyCfg?.risk_pct_per_trade) > 0
    ? Number(strategyCfg.risk_pct_per_trade)
    : CONFIG_LIMITS.RISK_PER_TRADE_DEFAULT;
  const maxRiskPct = Number(strategyCfg?.max_total_risk_pct) > 0
    ? Number(strategyCfg.max_total_risk_pct)
    : CONFIG_LIMITS.MAX_TOTAL_RISK_DEFAULT;
  const riskBudgetSlots = riskPct > 0 ? Math.max(1, Math.floor((maxRiskPct + 1e-6) / riskPct)) : currentMaxOpenTrades;

  return {
    currentMaxOpenTrades,
    riskBudgetSlots,
    autoAdjust: {
      enabled: autoEnabled,
      min: autoMin,
      max: autoMax,
      step: autoStep,
    },
  };
}

/**
 * Computes a validated, immutable Max Open Trades & Zero-Risk Auto-Adjust update plan.
 */
export function computeMaxOpenTradesPlan(strategyCfg = {}, options = {}) {
  const current = resolveCurrentSlotConfig(strategyCfg);
  const includeMaxTrades = Boolean(options?.includeMaxTrades);
  const includeAutoAdjust = Boolean(options?.includeAutoAdjust);

  const nextMaxOpenTrades = includeMaxTrades
    ? clampInt(
        options?.targetMaxOpenTrades,
        MAX_OPEN_TRADES_LIMITS.MIN,
        MAX_OPEN_TRADES_LIMITS.MAX,
        current.currentMaxOpenTrades
      )
    : current.currentMaxOpenTrades;

  const nextAutoEnabled = includeAutoAdjust
    ? Boolean(options?.autoEnabled)
    : current.autoAdjust.enabled;

  const rawMin = includeAutoAdjust ? options?.autoMin : current.autoAdjust.min;
  const rawMax = includeAutoAdjust ? options?.autoMax : current.autoAdjust.max;
  const rawStep = includeAutoAdjust ? options?.autoStep : current.autoAdjust.step;

  const nextAutoMin = clampInt(
    rawMin,
    MAX_OPEN_TRADES_LIMITS.AUTO_MIN_LO,
    MAX_OPEN_TRADES_LIMITS.AUTO_MIN_HI,
    current.autoAdjust.min
  );
  const minCeiling = nextAutoEnabled ? Math.max(nextAutoMin, nextMaxOpenTrades) : nextAutoMin;
  const nextAutoMax = clampInt(
    rawMax,
    minCeiling,
    MAX_OPEN_TRADES_LIMITS.AUTO_MAX_HI,
    Math.max(minCeiling, current.autoAdjust.max)
  );
  const nextAutoStep = clampInt(
    rawStep,
    MAX_OPEN_TRADES_LIMITS.STEP_MIN,
    MAX_OPEN_TRADES_LIMITS.STEP_MAX,
    current.autoAdjust.step
  );

  const updates = {};
  const changes = [];

  const maxTradesChanged = includeMaxTrades && nextMaxOpenTrades !== current.currentMaxOpenTrades;
  if (maxTradesChanged) {
    updates.max_open_trades = nextMaxOpenTrades;
    changes.push({
      field: 'max_open_trades',
      label: 'Max Open Trades',
      category: 'risk',
      before: String(current.currentMaxOpenTrades),
      after: String(nextMaxOpenTrades),
      beforeText: `${current.currentMaxOpenTrades}`,
      afterText: `${nextMaxOpenTrades}`,
    });
  }

  let autoAdjustChanged = false;
  if (includeAutoAdjust) {
    if (nextAutoEnabled !== current.autoAdjust.enabled) {
      autoAdjustChanged = true;
      updates.auto_adjust_max_trades_enabled = nextAutoEnabled;
      changes.push({
        field: 'auto_adjust_max_trades_enabled',
        label: 'Auto-Adjust Max Trades',
        category: 'risk',
        before: current.autoAdjust.enabled ? 'On' : 'Off',
        after: nextAutoEnabled ? 'On' : 'Off',
        beforeText: current.autoAdjust.enabled ? 'On' : 'Off',
        afterText: nextAutoEnabled ? 'On' : 'Off',
      });
    }
    if (nextAutoEnabled) {
      if (nextAutoMin !== current.autoAdjust.min) {
        autoAdjustChanged = true;
        updates.auto_adjust_max_trades_min = nextAutoMin;
        changes.push({
          field: 'auto_adjust_max_trades_min',
          label: 'Auto-Adjust Min',
          category: 'risk',
          before: String(current.autoAdjust.min),
          after: String(nextAutoMin),
          beforeText: `${current.autoAdjust.min}`,
          afterText: `${nextAutoMin}`,
        });
      }
      if (nextAutoMax !== current.autoAdjust.max) {
        autoAdjustChanged = true;
        updates.auto_adjust_max_trades_max = nextAutoMax;
        changes.push({
          field: 'auto_adjust_max_trades_max',
          label: 'Auto-Adjust Max',
          category: 'risk',
          before: String(current.autoAdjust.max),
          after: String(nextAutoMax),
          beforeText: `${current.autoAdjust.max}`,
          afterText: `${nextAutoMax}`,
        });
      }
      if (nextAutoStep !== current.autoAdjust.step) {
        autoAdjustChanged = true;
        updates.auto_adjust_max_trades_step = nextAutoStep;
        changes.push({
          field: 'auto_adjust_max_trades_step',
          label: 'Auto-Adjust Step',
          category: 'risk',
          before: `+${current.autoAdjust.step}`,
          after: `+${nextAutoStep}`,
          beforeText: `+${current.autoAdjust.step}`,
          afterText: `+${nextAutoStep}`,
        });
      }
      // Ensure bounds are explicitly persisted whenever turning Auto-Adjust ON so backend uses the exact displayed bounds
      if (updates.auto_adjust_max_trades_enabled === true) {
        updates.auto_adjust_max_trades_min = nextAutoMin;
        updates.auto_adjust_max_trades_max = nextAutoMax;
        updates.auto_adjust_max_trades_step = nextAutoStep;
      }
    }
  } else if (maxTradesChanged && current.autoAdjust.enabled && nextMaxOpenTrades > current.autoAdjust.max) {
    // Keep invariant: if Auto-Adjust is already enabled and base Max Open Trades rises above auto_max, lift auto_max safely
    const liftedMax = clamp(nextMaxOpenTrades + current.autoAdjust.step, nextMaxOpenTrades, MAX_OPEN_TRADES_LIMITS.AUTO_MAX_HI);
    updates.auto_adjust_max_trades_max = liftedMax;
    changes.push({
      field: 'auto_adjust_max_trades_max',
      label: 'Auto-Adjust Max',
      category: 'risk',
      before: String(current.autoAdjust.max),
      after: String(liftedMax),
      beforeText: `${current.autoAdjust.max}`,
      afterText: `${liftedMax}`,
    });
  }

  const summaryParts = [];
  if (maxTradesChanged) {
    summaryParts.push(`Max Open ${current.currentMaxOpenTrades}→${nextMaxOpenTrades}`);
  }
  if (autoAdjustChanged) {
    if (nextAutoEnabled) {
      summaryParts.push(`Auto-Adjust On (${nextAutoMin}–${nextAutoMax}, +${nextAutoStep})`);
    } else {
      summaryParts.push('Auto-Adjust Off');
    }
  }

  return {
    hasChange: maxTradesChanged || autoAdjustChanged,
    maxTradesChanged,
    autoAdjustChanged,
    direction: nextMaxOpenTrades > current.currentMaxOpenTrades
      ? 'increase'
      : nextMaxOpenTrades < current.currentMaxOpenTrades
        ? 'decrease'
        : 'keep',
    currentMaxOpenTrades: current.currentMaxOpenTrades,
    nextMaxOpenTrades,
    currentAutoAdjust: current.autoAdjust,
    nextAutoAdjust: {
      enabled: nextAutoEnabled,
      min: nextAutoMin,
      max: nextAutoMax,
      step: nextAutoStep,
    },
    updates,
    changes,
    summary: summaryParts.join(' · '),
  };
}

/**
 * Merges a user-selected subset of recommended tunes into a single validated config plan.
 */
export function computeRecommendedTunesPlan(selectedTunes = []) {
  const safeList = Array.isArray(selectedTunes) ? selectedTunes.filter((t) => t && t.updates) : [];
  const updates = {};
  const changes = [];
  const summaryParts = [];
  const allowedSet = new Set(ALLOWED_TUNE_CONFIG_FIELDS);

  for (let i = 0; i < safeList.length; i++) {
    const tune = safeList[i];
    let addedForTune = false;
    for (const [k, v] of Object.entries(tune.updates)) {
      if (!allowedSet.has(k)) continue;
      updates[k] = v;
      addedForTune = true;
    }
    if (addedForTune) {
      if (tune.shortBadge) summaryParts.push(tune.shortBadge);
      if (Array.isArray(tune.changes)) {
        for (const ch of tune.changes) {
          if (ch && ch.field && allowedSet.has(ch.field)) {
            changes.push(ch);
          }
        }
      }
    }
  }

  return {
    hasChange: Object.keys(updates).length > 0,
    count: summaryParts.length,
    selectedIds: safeList.map((t) => t.id),
    updates,
    changes,
    summary: summaryParts.join(' · '),
  };
}

/**
 * Produces a strictly allowlisted flat config patch from a slotPlan and/or tunePlan.
 */
export function sanitizeSlotAndTunePatch({ slotPlan = null, tunePlan = null } = {}) {
  const patch = {};
  if (slotPlan?.updates && typeof slotPlan.updates === 'object') {
    for (const key of ALLOWED_SLOT_CONFIG_FIELDS) {
      if (!Object.prototype.hasOwnProperty.call(slotPlan.updates, key)) continue;
      const val = slotPlan.updates[key];
      if (key === 'auto_adjust_max_trades_enabled') {
        patch[key] = Boolean(val);
      } else if (key === 'max_open_trades') {
        patch[key] = clampInt(val, MAX_OPEN_TRADES_LIMITS.MIN, MAX_OPEN_TRADES_LIMITS.MAX, MAX_OPEN_TRADES_LIMITS.DEFAULT);
      } else if (key === 'auto_adjust_max_trades_min') {
        patch[key] = clampInt(val, MAX_OPEN_TRADES_LIMITS.AUTO_MIN_LO, MAX_OPEN_TRADES_LIMITS.AUTO_MIN_HI, 1);
      } else if (key === 'auto_adjust_max_trades_max') {
        patch[key] = clampInt(val, MAX_OPEN_TRADES_LIMITS.AUTO_MAX_LO, MAX_OPEN_TRADES_LIMITS.AUTO_MAX_HI, 5);
      } else if (key === 'auto_adjust_max_trades_step') {
        patch[key] = clampInt(val, MAX_OPEN_TRADES_LIMITS.STEP_MIN, MAX_OPEN_TRADES_LIMITS.STEP_MAX, 1);
      }
    }
  }

  if (tunePlan?.updates && typeof tunePlan.updates === 'object') {
    for (const key of ALLOWED_TUNE_CONFIG_FIELDS) {
      if (!Object.prototype.hasOwnProperty.call(tunePlan.updates, key)) continue;
      const val = tunePlan.updates[key];
      if (key === 'tp_ratio') {
        const n = Number(val);
        if (Number.isFinite(n)) patch[key] = clamp(round2(n), CONFIG_LIMITS.TP_RATIO_MIN ?? 0.1, 10);
      } else if (key === 'trailing_stop_enabled' || key === 'release_risk_on_est_pnl_be') {
        patch[key] = Boolean(val);
      } else if (key === 'trailing_stop_type') {
        patch[key] = val === 'rr' ? 'rr' : 'pct';
      } else if (key === 'release_risk_est_pnl_mode') {
        patch[key] = val === 'rr' ? 'rr' : 'usdt';
      } else if (key === 'trailing_stop_rr') {
        const n = Number(val);
        if (Number.isFinite(n)) patch[key] = clamp(round2(n), 0.1, 10);
      } else if (key === 'trailing_activation_rr') {
        const n = Number(val);
        if (Number.isFinite(n)) patch[key] = clamp(round2(n), 0.1, 10);
      } else if (key === 'trailing_stop_distance_pct') {
        const n = Number(val);
        if (Number.isFinite(n)) patch[key] = clamp(round2(n), 0.1, 10);
      } else if (key === 'min_trade_interval_min') {
        patch[key] = clampInt(val, 0, 240, 0);
      } else if (key === 'max_open_trades_per_symbol') {
        patch[key] = clampInt(val, 1, 10, 1);
      } else if (key === 'live_rr_sequence' || key === 'exit_rr_sequence') {
        continue;
      } else if (key === 'release_risk_est_pnl_min_rr') {
        const n = Number(val);
        if (Number.isFinite(n)) patch[key] = clamp(round2(n), -2, 5);
      }
    }

    if (
      Object.prototype.hasOwnProperty.call(tunePlan.updates, 'live_rr_sequence') &&
      Object.prototype.hasOwnProperty.call(tunePlan.updates, 'exit_rr_sequence')
    ) {
      const sanitizedSeq = sanitizeRrSequencePair(
        tunePlan.updates.live_rr_sequence,
        tunePlan.updates.exit_rr_sequence
      );
      if (sanitizedSeq) {
        patch.live_rr_sequence = sanitizedSeq.live_rr_sequence;
        patch.exit_rr_sequence = sanitizedSeq.exit_rr_sequence;
      }
    }
  }

  return Object.keys(patch).length > 0 ? patch : null;
}

/**
 * Immutably applies validated slot & recommended tune updates onto a strategy config clone.
 */
export function applySlotAndTuneAdjustmentsToConfig(cfg = {}, { slotPlan = null, tunePlan = null } = {}) {
  const base = cfg && typeof cfg === 'object' ? { ...cfg } : {};
  const patch = sanitizeSlotAndTunePatch({ slotPlan, tunePlan });
  if (!patch) return base;
  const merged = { ...base, ...patch };
  if (
    merged.auto_adjust_max_trades_enabled &&
    merged.auto_adjust_max_trades_min != null &&
    merged.auto_adjust_max_trades_max != null &&
    Number(merged.auto_adjust_max_trades_min) > Number(merged.auto_adjust_max_trades_max)
  ) {
    merged.auto_adjust_max_trades_min = merged.auto_adjust_max_trades_max;
  }
  return merged;
}

/**
 * Full single-pass + O(N log N) Strategy Slot Capacity & Parameter Tuning Analyzer.
 *
 * Evaluates:
 *  1. Max Open Trades increase / decrease recommendation via sweep-line concurrency,
 *     cap saturation, risk-budget slot ratio, and solo vs. overlap expectancy split.
 *  2. Zero-Risk Auto-Adjust Max Trades (enabled + min/max/step) via breakeven / zero-risk
 *     protection rate and concurrency edge.
 *  3. Metric-backed Recommended Tunes (strictly real backend-supported fields):
 *     - Take Profit R:R (`tp_ratio`) from MFE capture & near-miss rate
 *     - Trailing Stop (`trailing_stop_enabled/type/rr/activation`) from profit giveback & green-to-red rate
 *     - Entry Cooldown (`min_trade_interval_min`) from rapid-burst loss clustering
 *     - Per-Symbol Cap (`max_open_trades_per_symbol`) from same-symbol overlap drawdown
 *     - Breakeven Risk Release (`release_risk_on_est_pnl_be`) from hold duration & breakeven lock synergy
 */
export function analyzeStrategySlotsAndTunes(trades = [], strategyConfig = {}, options = {}) {
  const safeTrades = Array.isArray(trades) ? trades : [];
  const cfg = strategyConfig && typeof strategyConfig === 'object' ? strategyConfig : {};
  const slAnalysis = options?.slAnalysis || null;
  const fallbackTargetR = Number(cfg.tp_ratio) > 0 ? Number(cfg.tp_ratio) : CONFIG_LIMITS.TP_RATIO_DEFAULT;

  const samples = [];
  let wins = 0;
  let losses = 0;
  let grossProfit = 0;
  let grossLoss = 0;
  let netPnl = 0;
  let totalR = 0;
  let breakevenCount = 0;
  let explicitMfeCount = 0;

  const winnerMfeList = [];
  const allMfeList = [];
  const winMaeList = [];
  const winDurList = [];
  const lossDurList = [];
  const symbolCounts = new Map();

  for (let i = 0; i < safeTrades.length; i++) {
    const s = extractNormalizedTrade(safeTrades[i], fallbackTargetR);
    if (!s) continue;
    samples.push(s);
    netPnl += s.pnl;
    totalR += s.exitR;
    if (s.isWin) {
      wins += 1;
      grossProfit += s.pnl;
      winnerMfeList.push(s.mfeR);
      winMaeList.push(s.maeR);
      if (s.durationMs !== null) winDurList.push(s.durationMs);
    } else if (s.isLoss) {
      losses += 1;
      grossLoss += Math.abs(s.pnl);
      if (s.durationMs !== null) lossDurList.push(s.durationMs);
    }
    if (s.reachedBreakeven) breakevenCount += 1;
    if (s.hasExplicitMfe) explicitMfeCount += 1;
    allMfeList.push(s.mfeR);
    symbolCounts.set(s.symbol, (symbolCounts.get(s.symbol) || 0) + 1);
  }

  const totalEvaluated = samples.length;
  const winRate = totalEvaluated > 0 ? round2((wins / totalEvaluated) * 100) : 0;
  const profitFactor = grossLoss > 0
    ? round2(grossProfit / grossLoss)
    : (grossProfit > 0 ? 99.99 : 0);
  const avgR = totalEvaluated > 0 ? round2(totalR / totalEvaluated) : 0;
  const zeroRiskProtectedRate = totalEvaluated > 0 ? round2((breakevenCount / totalEvaluated) * 100) : 0;

  const currentSlot = resolveCurrentSlotConfig(cfg);
  const { currentMaxOpenTrades, riskBudgetSlots, autoAdjust: currentAuto } = currentSlot;
  const concurrency = analyzeConcurrencySweep(samples, currentMaxOpenTrades);

  const confidence = totalEvaluated < MIN_TUNING_SAMPLE
    ? 'low'
    : totalEvaluated >= 18 && concurrency.hasIntervalData
      ? 'high'
      : 'moderate';

  // ── 1. Max Open Trades Recommendation ─────────────────────────────────────
  let slotDirection = 'hold';
  let recommendedMaxOpenTrades = currentMaxOpenTrades;
  let slotHeadline = `Keep Max Open Trades at ${currentMaxOpenTrades}`;
  let slotDetail = totalEvaluated < MIN_TUNING_SAMPLE
    ? `Need ${MIN_TUNING_SAMPLE}+ closed trades (${totalEvaluated} available) for statistically reliable slot scaling; manual adjustment remains available.`
    : `Peak overlap (${concurrency.peakConcurrentTrades}/${currentMaxOpenTrades}) and expectancy (${avgR >= 0 ? '+' : ''}${avgR.toFixed(2)}R) are balanced at the current slot cap.`;

  const overlapEdgeHealthy = concurrency.overlapCount < 3 || (
    concurrency.overlapAvgR >= 0 &&
    concurrency.overlapAvgR >= concurrency.soloAvgR - 0.35
  );
  const overlapEdgeDegraded = concurrency.overlapCount >= 4 && (
    concurrency.overlapAvgR < -0.12 &&
    concurrency.soloAvgR > concurrency.overlapAvgR + 0.25
  );

  if (totalEvaluated >= MIN_TUNING_SAMPLE) {
    if (overlapEdgeDegraded && currentMaxOpenTrades > 1) {
      slotDirection = 'decrease';
      const target = Math.max(1, Math.min(currentMaxOpenTrades - 1, Math.max(1, Math.floor(concurrency.avgConcurrentTrades))));
      recommendedMaxOpenTrades = target;
      slotHeadline = `Decrease Max Open Trades (${currentMaxOpenTrades} → ${target})`;
      slotDetail = `Overlapping trades average ${concurrency.overlapAvgR.toFixed(2)}R vs ${concurrency.soloAvgR >= 0 ? '+' : ''}${concurrency.soloAvgR.toFixed(2)}R solo (${concurrency.overlapCount} overlapped) — tightening slots curbs correlated drawdown.`;
    } else if ((netPnl < 0 || profitFactor < 0.95) && currentMaxOpenTrades > 1) {
      slotDirection = 'decrease';
      const cut = currentMaxOpenTrades >= 5 && profitFactor < 0.75 ? 2 : 1;
      recommendedMaxOpenTrades = Math.max(1, currentMaxOpenTrades - cut);
      slotHeadline = `Decrease Max Open Trades (${currentMaxOpenTrades} → ${recommendedMaxOpenTrades})`;
      slotDetail = `Underperforming PF ${profitFactor.toFixed(2)} (${winRate.toFixed(0)}% WR) — lowering concurrent slots reduces clustered exposure while tuning edge.`;
    } else if (
      netPnl > 0 &&
      profitFactor >= 1.25 &&
      overlapEdgeHealthy &&
      currentMaxOpenTrades < MAX_OPEN_TRADES_LIMITS.MAX &&
      (
        (concurrency.hasIntervalData && (concurrency.capHitPct >= 20 || concurrency.peakConcurrentTrades >= currentMaxOpenTrades)) ||
        (currentMaxOpenTrades < riskBudgetSlots && profitFactor >= 1.45 && totalEvaluated >= 10)
      )
    ) {
      slotDirection = 'increase';
      const headroom = Math.max(riskBudgetSlots + 2, currentMaxOpenTrades + 2);
      const step = concurrency.capHitPct >= 40 && profitFactor >= 1.6 ? 2 : 1;
      recommendedMaxOpenTrades = clamp(currentMaxOpenTrades + step, currentMaxOpenTrades + 1, Math.min(MAX_OPEN_TRADES_LIMITS.MAX, headroom));
      slotHeadline = `Increase Max Open Trades (${currentMaxOpenTrades} → ${recommendedMaxOpenTrades})`;
      slotDetail = concurrency.capHitPct >= 20
        ? `Hit the ${currentMaxOpenTrades}-slot ceiling on ${concurrency.capHitPct.toFixed(0)}% of trades while maintaining PF ${profitFactor.toFixed(2)} — expanding slots captures missed setups.`
        : `Risk budget funds ${riskBudgetSlots} full-risk slots vs ${currentMaxOpenTrades} open limit with strong PF ${profitFactor.toFixed(2)} — safe room to add +${recommendedMaxOpenTrades - currentMaxOpenTrades} slot(s).`;
    } else if (
      profitFactor < 1.15 &&
      currentMaxOpenTrades > Math.max(2, riskBudgetSlots + 2) &&
      concurrency.hasIntervalData &&
      concurrency.peakConcurrentTrades <= currentMaxOpenTrades - 2
    ) {
      slotDirection = 'decrease';
      recommendedMaxOpenTrades = Math.max(2, Math.max(riskBudgetSlots, concurrency.peakConcurrentTrades + 1));
      slotHeadline = `Trim Idle Max Open Trades (${currentMaxOpenTrades} → ${recommendedMaxOpenTrades})`;
      slotDetail = `Peak concurrency was only ${concurrency.peakConcurrentTrades} vs ${currentMaxOpenTrades} cap (risk budget supports ${riskBudgetSlots} slots) — trimming cap aligns with realized exposure.`;
    }
  }

  const slotRecommendation = {
    direction: slotDirection,
    favorable: slotDirection !== 'hold',
    currentMaxOpenTrades,
    recommendedMaxOpenTrades,
    delta: recommendedMaxOpenTrades - currentMaxOpenTrades,
    confidence,
    headline: slotHeadline,
    detail: slotDetail,
  };

  // ── 2. Zero-Risk Auto-Adjust Recommendation ───────────────────────────────
  const anchorBaseMax = recommendedMaxOpenTrades;
  const suggestedAutoMin = clamp(
    Math.min(anchorBaseMax, Math.max(1, anchorBaseMax - 1)),
    MAX_OPEN_TRADES_LIMITS.AUTO_MIN_LO,
    MAX_OPEN_TRADES_LIMITS.AUTO_MIN_HI
  );
  const suggestedAutoMax = clamp(
    Math.max(anchorBaseMax + 2, Math.min(anchorBaseMax + 4, concurrency.peakConcurrentTrades + 2)),
    anchorBaseMax,
    MAX_OPEN_TRADES_LIMITS.AUTO_MAX_HI
  );
  const suggestedAutoStep = zeroRiskProtectedRate >= 65 && profitFactor >= 1.5 ? 2 : 1;

  let autoAction = 'keep';
  let recommendedAutoEnabled = currentAuto.enabled;
  let autoHeadline = currentAuto.enabled
    ? `Keep Auto-Adjust ON (${currentAuto.min}–${currentAuto.max}, +${currentAuto.step})`
    : 'Keep Auto-Adjust OFF';
  let autoDetail = totalEvaluated < MIN_TUNING_SAMPLE
    ? `Need ${MIN_TUNING_SAMPLE}+ closed trades to verify zero-risk expansion edge (${zeroRiskProtectedRate.toFixed(0)}% BE rate so far).`
    : `Current Auto-Adjust setting matches the observed ${zeroRiskProtectedRate.toFixed(0)}% zero-risk protection rate.`;

  if (totalEvaluated >= MIN_TUNING_SAMPLE) {
    if (
      !currentAuto.enabled &&
      netPnl > 0 &&
      profitFactor >= 1.2 &&
      zeroRiskProtectedRate >= 45 &&
      overlapEdgeHealthy &&
      (concurrency.capHitPct >= 15 || concurrency.peakConcurrentTrades >= Math.max(1, currentMaxOpenTrades - 1) || zeroRiskProtectedRate >= 60)
    ) {
      autoAction = 'enable';
      recommendedAutoEnabled = true;
      autoHeadline = `Enable Auto-Adjust (${suggestedAutoMin}–${suggestedAutoMax}, +${suggestedAutoStep})`;
      autoDetail = `${zeroRiskProtectedRate.toFixed(0)}% of trades reach breakeven/zero-risk (PF ${profitFactor.toFixed(2)}) — expanding slots only when live risk hits 0 USDT compounds capacity safely.`;
    } else if (
      currentAuto.enabled &&
      (netPnl < 0 || profitFactor < 1.0 || overlapEdgeDegraded || zeroRiskProtectedRate < 30)
    ) {
      autoAction = 'disable';
      recommendedAutoEnabled = false;
      autoHeadline = 'Disable Auto-Adjust Max Trades';
      autoDetail = overlapEdgeDegraded
        ? `Overlapping trades lose ${concurrency.overlapAvgR.toFixed(2)}R on average — disable dynamic slot expansion until edge stabilizes.`
        : `Low zero-risk protection (${zeroRiskProtectedRate.toFixed(0)}%) or PF ${profitFactor.toFixed(2)} — lock capacity to fixed Max Open Trades.`;
    } else if (
      currentAuto.enabled &&
      (currentAuto.max < anchorBaseMax + 1 || (currentAuto.step !== suggestedAutoStep && profitFactor >= 1.5))
    ) {
      autoAction = 'tune';
      recommendedAutoEnabled = true;
      autoHeadline = `Tune Auto-Adjust (${suggestedAutoMin}–${suggestedAutoMax}, +${suggestedAutoStep})`;
      autoDetail = `Align dynamic ceiling (${currentAuto.max} → ${suggestedAutoMax}) and step (+${currentAuto.step} → +${suggestedAutoStep}) with ${zeroRiskProtectedRate.toFixed(0)}% BE protection rate.`;
    }
  }

  const autoAdjustRecommendation = {
    action: autoAction,
    favorable: autoAction !== 'keep',
    confidence,
    current: currentAuto,
    recommended: {
      enabled: recommendedAutoEnabled,
      min: suggestedAutoMin,
      max: suggestedAutoMax,
      step: suggestedAutoStep,
    },
    headline: autoHeadline,
    detail: autoDetail,
  };

  // ── 3. Metric-Backed Recommended Strategy Tunes ───────────────────────────
  const tunes = [];

  // Sorted MFE arrays for percentile calculation
  const sortedWinMfe = winnerMfeList.slice().sort((a, b) => a - b);
  const sortedAllMfe = allMfeList.slice().sort((a, b) => a - b);
  const medianWinMfeR = percentileOf(sortedWinMfe, 0.5);
  const p65WinMfeR = percentileOf(sortedWinMfe, 0.65);
  const p75AllMfeR = percentileOf(sortedAllMfe, 0.75);
  const avgWinMaeR = winMaeList.length > 0
    ? round2(winMaeList.reduce((acc, v) => acc + v, 0) / winMaeList.length)
    : null;

  // 3A. Take Profit R:R Tune (`tp_ratio` for Fixed TP; `live_rr_sequence`/`exit_rr_sequence` for Dynamic R:R Ratchets)
  const tpMode = String(cfg.tp_mode || 'fixed').toLowerCase();
  const isDynamicRr = tpMode === 'exp_rr_seq' || tpMode === 'exp_rr_seq_switch';
  const isFixedTp = !isDynamicRr && tpMode !== 'signal' && tpMode !== 'none';
  const currentTpRatio = round2(Number(cfg.tp_ratio) > 0 ? Number(cfg.tp_ratio) : CONFIG_LIMITS.TP_RATIO_DEFAULT);

  const rawLiveSeq = Array.isArray(cfg.live_rr_sequence) && cfg.live_rr_sequence.length > 0
    ? cfg.live_rr_sequence
    : [1, 2, 4];
  const rawExitSeq = Array.isArray(cfg.exit_rr_sequence) && cfg.exit_rr_sequence.length === rawLiveSeq.length
    ? cfg.exit_rr_sequence
    : rawLiveSeq.map((v, i) => (i === 0 ? 0 : round2(Math.max(0, Number(rawLiveSeq[i - 1]) || 0))));
  const parsedLadder = sanitizeRrSequencePair(rawLiveSeq, rawExitSeq) || {
    live_rr_sequence: [1, 2, 4],
    exit_rr_sequence: [0, 1, 2],
  };
  const liveSeq = parsedLadder.live_rr_sequence;
  const exitSeq = parsedLadder.exit_rr_sequence;
  const firstTriggerR = liveSeq[0];
  const firstLockR = exitSeq[0];
  const topRungR = liveSeq[liveSeq.length - 1];

  let tpReachCount = 0;
  let nearMissCount = 0;
  let reached1RCount = 0;
  let greenToRedCount = 0;
  let givebackRSum = 0;
  let firstRungHitCount = 0;
  let firstRungNearMissCount = 0;
  let postRungGivebackRSum = 0;
  let postRungRetraceCount = 0;
  let topRungOvershootCount = 0;

  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (isFixedTp) {
      if (s.mfeR >= currentTpRatio * 0.98) tpReachCount += 1;
      else if (s.mfeR >= currentTpRatio * 0.68 && s.exitR < currentTpRatio * 0.45) nearMissCount += 1;
    } else if (isDynamicRr) {
      if (s.mfeR >= firstTriggerR * 0.98) {
        firstRungHitCount += 1;
        postRungGivebackRSum += Math.max(0, s.mfeR - s.exitR);
        if (s.exitR <= firstLockR + 0.15) postRungRetraceCount += 1;
      } else if (s.mfeR >= firstTriggerR * 0.65 && s.exitR <= 0.15) {
        firstRungNearMissCount += 1;
      }
      if (s.mfeR >= topRungR * 1.25) {
        topRungOvershootCount += 1;
      }
    }
    if (s.mfeR >= 1.0) {
      reached1RCount += 1;
      givebackRSum += Math.max(0, s.mfeR - s.exitR);
      if (s.exitR <= 0.15) greenToRedCount += 1;
    }
  }

  const tpReachRate = totalEvaluated > 0 ? round2((tpReachCount / totalEvaluated) * 100) : 0;
  const nearMissRate = totalEvaluated > 0 ? round2((nearMissCount / totalEvaluated) * 100) : 0;
  const greenToRedRate = reached1RCount > 0 ? round2((greenToRedCount / reached1RCount) * 100) : 0;
  const avgGivebackR = reached1RCount > 0 ? round2(givebackRSum / reached1RCount) : 0;
  const firstRungHitRate = totalEvaluated > 0 ? round2((firstRungHitCount / totalEvaluated) * 100) : 0;
  const firstRungNearMissRate = totalEvaluated > 0 ? round2((firstRungNearMissCount / totalEvaluated) * 100) : 0;
  const postRungAvgGivebackR = firstRungHitCount > 0 ? round2(postRungGivebackRSum / firstRungHitCount) : 0;
  const postRungRetraceRate = firstRungHitCount > 0 ? round2((postRungRetraceCount / firstRungHitCount) * 100) : 0;

  if (totalEvaluated >= MIN_TUNING_SAMPLE && isFixedTp && explicitMfeCount >= Math.ceil(totalEvaluated * 0.4)) {
    // Case 1: Winners routinely overshoot TP -> raise TP ratio
    if (
      p65WinMfeR !== null &&
      winnerMfeList.length >= 4 &&
      p65WinMfeR >= currentTpRatio * 1.22 &&
      tpReachRate >= 35
    ) {
      const nextTp = clamp(roundQuarter(Math.min(currentTpRatio * 1.5, p65WinMfeR)), 0.5, 6.0);
      if (nextTp >= currentTpRatio + 0.25) {
        tunes.push({
          id: 'tp_ratio',
          category: 'exit',
          title: 'Raise Take Profit Target',
          shortBadge: `TP ${currentTpRatio}R→${nextTp}R`,
          impactLabel: `P65 Win MFE ${p65WinMfeR.toFixed(2)}R · ${tpReachRate.toFixed(0)}% hit TP`,
          headline: `Extend TP from ${currentTpRatio}R to ${nextTp}R`,
          detail: `65th-percentile winner excursion reaches ${p65WinMfeR.toFixed(2)}R and ${tpReachRate.toFixed(0)}% of trades reach current TP — raising target captures unharvested trend extension.`,
          confidence: winnerMfeList.length >= 10 ? 'high' : 'moderate',
          priority: 2,
          favorable: true,
          updates: { tp_ratio: nextTp },
          changes: [{
            field: 'tp_ratio',
            label: 'TP Ratio',
            category: 'exit',
            before: `${currentTpRatio}R`,
            after: `${nextTp}R`,
            beforeText: `${currentTpRatio}R`,
            afterText: `${nextTp}R`,
          }],
          metrics: { currentTpRatio, nextTp, p65WinMfeR: round2(p65WinMfeR), tpReachRate },
        });
      }
    }
    // Case 2: Frequent near-misses reversing before TP -> tighten TP ratio
    else if (
      nearMissRate >= 25 &&
      tpReachRate < 30 &&
      p75AllMfeR !== null &&
      p75AllMfeR < currentTpRatio * 0.92 &&
      currentTpRatio >= 1.25
    ) {
      const nextTp = clamp(roundQuarter(Math.max(1.0, p75AllMfeR * 0.95)), 1.0, currentTpRatio - 0.25);
      if (nextTp <= currentTpRatio - 0.25) {
        tunes.push({
          id: 'tp_ratio',
          category: 'exit',
          title: 'Tighten Take Profit Target',
          shortBadge: `TP ${currentTpRatio}R→${nextTp}R`,
          impactLabel: `${nearMissRate.toFixed(0)}% near-miss · P75 MFE ${p75AllMfeR.toFixed(2)}R`,
          headline: `Lower TP from ${currentTpRatio}R to ${nextTp}R`,
          detail: `${nearMissRate.toFixed(0)}% of trades reached ≥68% of target then reversed before TP (only ${tpReachRate.toFixed(0)}% hit ${currentTpRatio}R). Banking at ${nextTp}R converts near-misses into realized wins.`,
          confidence: totalEvaluated >= 12 ? 'high' : 'moderate',
          priority: 1,
          favorable: true,
          updates: { tp_ratio: nextTp },
          changes: [{
            field: 'tp_ratio',
            label: 'TP Ratio',
            category: 'exit',
            before: `${currentTpRatio}R`,
            after: `${nextTp}R`,
            beforeText: `${currentTpRatio}R`,
            afterText: `${nextTp}R`,
          }],
          metrics: { currentTpRatio, nextTp, nearMissRate, tpReachRate, p75AllMfeR: round2(p75AllMfeR) },
        });
      }
    }
  } else if (totalEvaluated >= MIN_TUNING_SAMPLE && isDynamicRr && explicitMfeCount >= Math.ceil(totalEvaluated * 0.4)) {
    // Dynamic R:R Ratchet Ladder Tuning (`live_rr_sequence` & `exit_rr_sequence`) — never touches unused `tp_ratio`
    const isSwitchMode = tpMode === 'exp_rr_seq_switch';
    const ladderNoun = isSwitchMode ? 'primary ratchet ladder' : 'ratchet ladder';

    // Case 1: Trades frequently stall before reaching Rung 1 -> lower first ratchet trigger
    if (
      firstTriggerR >= 1.1 &&
      (
        firstRungNearMissRate >= 20 ||
        (firstRungHitRate < 35 && p75AllMfeR !== null && p75AllMfeR >= 0.7 && p75AllMfeR < firstTriggerR * 0.95)
      )
    ) {
      const upperBound = round2(Math.min(firstTriggerR - 0.2, liveSeq.length > 1 ? liveSeq[1] - 0.25 : firstTriggerR - 0.2));
      const rawNextFirst = roundQuarter(Math.max(0.75, Math.min(upperBound, (p75AllMfeR || firstTriggerR * 0.78) * 0.92)));
      const nextFirstTrigger = clamp(rawNextFirst, 0.75, upperBound);
      const nextFirstLock = round2(Math.min(firstLockR, Math.max(0, nextFirstTrigger - 0.5)));
      const candidatePair = sanitizeRrSequencePair(
        [nextFirstTrigger, ...liveSeq.slice(1)],
        [nextFirstLock, ...exitSeq.slice(1)]
      );
      if (candidatePair && nextFirstTrigger <= firstTriggerR - 0.2) {
        const changes = [{
          field: 'live_rr_sequence',
          label: 'RR Ladder',
          category: 'exit',
          before: formatRrSeqList(liveSeq),
          after: formatRrSeqList(candidatePair.live_rr_sequence),
          beforeText: formatRrSeqCompact(liveSeq),
          afterText: formatRrSeqCompact(candidatePair.live_rr_sequence),
        }];
        if (candidatePair.exit_rr_sequence[0] !== firstLockR) {
          changes.push({
            field: 'exit_rr_sequence',
            label: 'Exit RR Sequence',
            category: 'exit',
            before: formatRrSeqList(exitSeq),
            after: formatRrSeqList(candidatePair.exit_rr_sequence),
            beforeText: formatRrSeqCompact(exitSeq),
            afterText: formatRrSeqCompact(candidatePair.exit_rr_sequence),
          });
        }
        tunes.push({
          id: 'rr_ladder',
          category: 'exit',
          title: 'Lower First Ratchet Trigger',
          shortBadge: `Rung 1 ${firstTriggerR}R→${nextFirstTrigger}R`,
          impactLabel: `${firstRungNearMissRate.toFixed(0)}% stall before ${firstTriggerR}R · ${firstRungHitRate.toFixed(0)}% hit rung 1`,
          headline: `Trigger first ratchet earlier (${firstTriggerR}R → ${nextFirstTrigger}R)`,
          detail: `${firstRungNearMissCount}/${totalEvaluated} trades reversed after reaching ≥65% of your ${firstTriggerR}R first trigger (only ${firstRungHitRate.toFixed(0)}% armed rung 1). Lowering rung 1 in your ${ladderNoun} locks breakeven/profit sooner.`,
          confidence: totalEvaluated >= 12 ? 'high' : 'moderate',
          priority: 1,
          favorable: true,
          updates: {
            live_rr_sequence: candidatePair.live_rr_sequence,
            exit_rr_sequence: candidatePair.exit_rr_sequence,
          },
          changes,
          metrics: {
            firstTriggerR,
            nextFirstTrigger,
            firstRungHitRate,
            firstRungNearMissRate,
            p75AllMfeR: p75AllMfeR !== null ? round2(p75AllMfeR) : null,
          },
        });
      }
    }
    // Case 2: Trades reach ratchet rungs but give back excessive open profit -> tighten exit_rr_sequence lock floors
    else if (
      firstRungHitCount >= 3 &&
      (postRungAvgGivebackR >= 0.8 || postRungRetraceRate >= 35)
    ) {
      const noiseCushion = clamp(roundQuarter(Math.max(0.75, (avgWinMaeR ?? 0.45) * 1.6)), 0.75, 1.25);
      const nextExit = exitSeq.map((curLock, idx) => {
        const trig = liveSeq[idx];
        const targetLock = floorQuarter(trig - noiseCushion);
        const boundedLock = Math.max(curLock, Math.min(round2(trig - 0.5), targetLock));
        return round2(boundedLock);
      });
      for (let i = 1; i < nextExit.length; i++) {
        if (nextExit[i] < nextExit[i - 1]) nextExit[i] = nextExit[i - 1];
      }
      const maxLift = nextExit.reduce((best, val, idx) => Math.max(best, round2(val - exitSeq[idx])), 0);
      const candidatePair = sanitizeRrSequencePair(liveSeq, nextExit);
      if (candidatePair && maxLift >= 0.25) {
        tunes.push({
          id: 'rr_ladder',
          category: 'exit',
          title: 'Tighten Ratchet Lock Floors',
          shortBadge: `Locks ${formatRrSeqCompact(exitSeq)}→${formatRrSeqCompact(candidatePair.exit_rr_sequence)}`,
          impactLabel: `${postRungAvgGivebackR.toFixed(2)}R avg giveback · ${firstRungHitRate.toFixed(0)}% hit rung 1`,
          headline: `Raise ratchet SL locks while keeping ≥${noiseCushion}R breathing room`,
          detail: `Trades crossing your ${firstTriggerR}R trigger still give back ${postRungAvgGivebackR.toFixed(2)}R on average${p65WinMfeR !== null ? ` (P65 Win MFE ${p65WinMfeR.toFixed(2)}R)` : ''}. Tightening lock floors in your ${ladderNoun} banks more of each milestone while surviving ${avgWinMaeR !== null ? `${avgWinMaeR.toFixed(2)}R` : 'normal'} pullback noise.`,
          confidence: firstRungHitCount >= 6 ? 'high' : 'moderate',
          priority: 2,
          favorable: true,
          updates: {
            live_rr_sequence: candidatePair.live_rr_sequence,
            exit_rr_sequence: candidatePair.exit_rr_sequence,
          },
          changes: [{
            field: 'exit_rr_sequence',
            label: 'Exit RR Sequence',
            category: 'exit',
            before: formatRrSeqList(exitSeq),
            after: formatRrSeqList(candidatePair.exit_rr_sequence),
            beforeText: formatRrSeqCompact(exitSeq),
            afterText: formatRrSeqCompact(candidatePair.exit_rr_sequence),
          }],
          metrics: {
            firstRungHitRate,
            postRungAvgGivebackR,
            postRungRetraceRate,
            noiseCushion,
            p65WinMfeR: p65WinMfeR !== null ? round2(p65WinMfeR) : null,
          },
        });
      }
    }
    // Case 3: Winners routinely overshoot top ratchet milestone -> extend ladder with an upper rung
    else if (
      winnerMfeList.length >= 4 &&
      topRungOvershootCount >= 3 &&
      p65WinMfeR !== null &&
      p65WinMfeR >= topRungR * 1.25 &&
      liveSeq.length < 6
    ) {
      const noiseCushion = clamp(roundQuarter(Math.max(0.75, (avgWinMaeR ?? 0.5) * 1.6)), 0.75, 1.5);
      const nextTopLive = clamp(roundQuarter(Math.min(topRungR * 1.75, p65WinMfeR)), round2(topRungR + 0.5), 25);
      const nextTopExit = round2(Math.max(exitSeq[exitSeq.length - 1] + 0.25, floorQuarter(nextTopLive - noiseCushion)));
      const candidatePair = sanitizeRrSequencePair(
        [...liveSeq, nextTopLive],
        [...exitSeq, nextTopExit]
      );
      if (candidatePair) {
        tunes.push({
          id: 'rr_ladder',
          category: 'exit',
          title: 'Extend Ratchet Ladder Top Rung',
          shortBadge: `Seq +${nextTopLive}R (lock ${nextTopExit}R)`,
          impactLabel: `P65 Win MFE ${p65WinMfeR.toFixed(2)}R · ${topRungOvershootCount} overshoot ${topRungR}R`,
          headline: `Add ${nextTopLive}R→${nextTopExit}R top milestone to ratchet ladder`,
          detail: `${topRungOvershootCount} winners extended ≥25% past your ${topRungR}R top rung (P65 Win MFE ${p65WinMfeR.toFixed(2)}R). Adding a ${nextTopLive}R milestone in your ${ladderNoun} keeps locking upside on runners.`,
          confidence: winnerMfeList.length >= 10 ? 'high' : 'moderate',
          priority: 2,
          favorable: true,
          updates: {
            live_rr_sequence: candidatePair.live_rr_sequence,
            exit_rr_sequence: candidatePair.exit_rr_sequence,
          },
          changes: [
            {
              field: 'live_rr_sequence',
              label: 'RR Ladder',
              category: 'exit',
              before: formatRrSeqList(liveSeq),
              after: formatRrSeqList(candidatePair.live_rr_sequence),
              beforeText: formatRrSeqCompact(liveSeq),
              afterText: formatRrSeqCompact(candidatePair.live_rr_sequence),
            },
            {
              field: 'exit_rr_sequence',
              label: 'Exit RR Sequence',
              category: 'exit',
              before: formatRrSeqList(exitSeq),
              after: formatRrSeqList(candidatePair.exit_rr_sequence),
              beforeText: formatRrSeqCompact(exitSeq),
              afterText: formatRrSeqCompact(candidatePair.exit_rr_sequence),
            },
          ],
          metrics: {
            topRungR,
            nextTopLive,
            nextTopExit,
            topRungOvershootCount,
            p65WinMfeR: round2(p65WinMfeR),
          },
        });
      }
    }
  }

  // 3B. Trailing Stop Tune (`trailing_stop_enabled`, `trailing_stop_type`, `trailing_stop_rr`, `trailing_activation_rr`)
  const trailingOn = Boolean(cfg.trailing_stop_enabled);
  const currentTrailRr = round2(Number(cfg.trailing_stop_rr) > 0 ? Number(cfg.trailing_stop_rr) : 1.0);
  if (totalEvaluated >= MIN_TUNING_SAMPLE && reached1RCount >= 3) {
    if (!trailingOn && (greenToRedRate >= 25 || avgGivebackR >= 0.65)) {
      const baseActivationRr = clamp(roundQuarter(Math.max(0.75, Math.min(1.5, (medianWinMfeR || 1.2) * 0.6))), 0.5, 1.5);
      // When paired with a Dynamic R:R ratchet ladder, align trailing activation with the first ratchet trigger
      // so continuous trailing complements discrete rungs cleanly instead of arming at an arbitrary offset.
      const suggestedActivationRr = isDynamicRr && firstTriggerR >= 0.5 && firstTriggerR <= 2.0
        ? round2(firstTriggerR)
        : baseActivationRr;
      const suggestedTrailRr = clamp(roundQuarter(Math.max(0.4, Math.min(1.25, (avgWinMaeR ?? 0.5) * 1.25))), 0.5, 1.25);
      tunes.push({
        id: 'trailing_stop',
        category: 'exit',
        title: isDynamicRr ? 'Pair R:R Trailing with Ratchets' : 'Enable R:R Trailing Stop',
        shortBadge: `Trail On (${suggestedTrailRr}R @ ${suggestedActivationRr}R)`,
        impactLabel: `${greenToRedRate.toFixed(0)}% green→red · ${avgGivebackR.toFixed(2)}R giveback`,
        headline: isDynamicRr
          ? `Add ${suggestedTrailRr}R trail after +${suggestedActivationRr}R alongside ${formatRrSeqCompact(liveSeq)} ratchets`
          : `Protect profits with ${suggestedTrailRr}R trail after +${suggestedActivationRr}R`,
        detail: isDynamicRr
          ? `${greenToRedCount}/${reached1RCount} trades that reached +1R gave back profit (avg ${avgGivebackR.toFixed(2)}R giveback). R:R trailing complements your ${formatRrSeqCompact(liveSeq)} ratchet ladder by locking gains continuously between discrete rungs while surviving ${avgWinMaeR !== null ? `${avgWinMaeR.toFixed(2)}R` : 'normal'} pullback noise.`
          : `${greenToRedCount}/${reached1RCount} trades that reached +1R gave back profit (avg ${avgGivebackR.toFixed(2)}R giveback). Enabling trailing stop locks winners while surviving ${avgWinMaeR !== null ? `${avgWinMaeR.toFixed(2)}R` : 'normal'} pullback noise.`,
        confidence: reached1RCount >= 6 ? 'high' : 'moderate',
        priority: 1,
        favorable: true,
        updates: {
          trailing_stop_enabled: true,
          trailing_stop_type: 'rr',
          trailing_activation_rr: suggestedActivationRr,
          trailing_stop_rr: suggestedTrailRr,
        },
        changes: [
          { field: 'trailing_stop_enabled', label: 'Trailing Stop', category: 'exit', before: 'Off', after: 'On', beforeText: 'Off', afterText: 'On' },
          { field: 'trailing_stop_rr', label: 'Trailing Stop R', category: 'exit', before: `${currentTrailRr}R`, after: `${suggestedTrailRr}R`, beforeText: `${currentTrailRr}R`, afterText: `${suggestedTrailRr}R` },
          { field: 'trailing_activation_rr', label: 'Trailing Activate R', category: 'exit', before: `${round2(Number(cfg.trailing_activation_rr) || 0)}R`, after: `${suggestedActivationRr}R`, beforeText: `${round2(Number(cfg.trailing_activation_rr) || 0)}R`, afterText: `${suggestedActivationRr}R` },
        ],
        metrics: { greenToRedRate, avgGivebackR, reached1RCount, suggestedActivationRr, suggestedTrailRr, isDynamicRr },
      });
    } else if (trailingOn && avgGivebackR >= 0.8 && currentTrailRr > 0.6) {
      const nextTrailRr = clamp(roundQuarter(Math.max(0.5, currentTrailRr * 0.75)), 0.5, currentTrailRr - 0.25);
      if (nextTrailRr <= currentTrailRr - 0.25) {
        tunes.push({
          id: 'trailing_stop',
          category: 'exit',
          title: 'Tighten Trailing Stop',
          shortBadge: `Trail ${currentTrailRr}R→${nextTrailRr}R`,
          impactLabel: `Avg giveback ${avgGivebackR.toFixed(2)}R · ${greenToRedRate.toFixed(0)}% green→red`,
          headline: `Tighten trailing stop from ${currentTrailRr}R to ${nextTrailRr}R`,
          detail: isDynamicRr
            ? `Trades hitting +1R still give back ${avgGivebackR.toFixed(2)}R on average — tightening the trail between your ${formatRrSeqCompact(liveSeq)} ratchet rungs preserves more open profit.`
            : `Trades hitting +1R still give back ${avgGivebackR.toFixed(2)}R on average — tightening the trail preserves more open profit.`,
          confidence: reached1RCount >= 6 ? 'high' : 'moderate',
          priority: 2,
          favorable: true,
          updates: {
            trailing_stop_type: 'rr',
            trailing_stop_rr: nextTrailRr,
          },
          changes: [
            { field: 'trailing_stop_rr', label: 'Trailing Stop R', category: 'exit', before: `${currentTrailRr}R`, after: `${nextTrailRr}R`, beforeText: `${currentTrailRr}R`, afterText: `${nextTrailRr}R` },
          ],
          metrics: { greenToRedRate, avgGivebackR, currentTrailRr, nextTrailRr, isDynamicRr },
        });
      }
    }
  }

  // 3C. Entry Cooldown Tune (`min_trade_interval_min`) from Burst-Loss Clustering
  const currentCooldownMin = clampInt(cfg.min_trade_interval_min, 0, 240, 0);
  const chronological = samples.filter((s) => s.entryMs > 0).sort((a, b) => a.entryMs - b.entryMs);
  let burstCount = 0;
  let burstLosses = 0;
  let nonBurstCount = 0;
  let nonBurstLosses = 0;
  const lossGapMinList = [];

  for (let i = 1; i < chronological.length; i++) {
    const gapMin = (chronological[i].entryMs - chronological[i - 1].entryMs) / 60000;
    if (gapMin <= 20) {
      burstCount += 1;
      if (chronological[i].isLoss) {
        burstLosses += 1;
        lossGapMinList.push(gapMin);
      }
    } else {
      nonBurstCount += 1;
      if (chronological[i].isLoss) nonBurstLosses += 1;
    }
  }

  const burstLossRate = burstCount > 0 ? round2((burstLosses / burstCount) * 100) : 0;
  const nonBurstLossRate = nonBurstCount > 0 ? round2((nonBurstLosses / nonBurstCount) * 100) : 0;

  if (
    totalEvaluated >= MIN_TUNING_SAMPLE &&
    burstCount >= 4 &&
    burstLossRate >= 60 &&
    (nonBurstCount < 3 || burstLossRate >= nonBurstLossRate + 12)
  ) {
    const suggestedCooldown = currentCooldownMin < 15 ? 15 : currentCooldownMin < 30 ? 30 : 45;
    if (suggestedCooldown > currentCooldownMin) {
      tunes.push({
        id: 'min_trade_interval',
        category: 'scope',
        title: 'Add Entry Cooldown',
        shortBadge: `Cooldown ${currentCooldownMin}m→${suggestedCooldown}m`,
        impactLabel: `${burstLossRate.toFixed(0)}% loss in ≤20m bursts (${burstCount} trades)`,
        headline: `Set min trade spacing to ${suggestedCooldown}m`,
        detail: `Rapid entries spaced ≤20m apart lost ${burstLossRate.toFixed(0)}% of the time${nonBurstCount >= 3 ? ` vs ${nonBurstLossRate.toFixed(0)}% when spaced` : ''} — adding a ${suggestedCooldown}m cooldown filters whipsaw clusters.`,
        confidence: burstCount >= 7 ? 'high' : 'moderate',
        priority: 2,
        favorable: true,
        updates: { min_trade_interval_min: suggestedCooldown },
        changes: [{
          field: 'min_trade_interval_min',
          label: 'Trade Cooldown',
          category: 'scope',
          before: `${currentCooldownMin}m`,
          after: `${suggestedCooldown}m`,
          beforeText: `${currentCooldownMin}m`,
          afterText: `${suggestedCooldown}m`,
        }],
        metrics: { currentCooldownMin, suggestedCooldown, burstCount, burstLossRate, nonBurstLossRate },
      });
    }
  }

  // 3D. Max Open Trades Per Symbol Tune (`max_open_trades_per_symbol`)
  const currentMaxPerSymbol = clampInt(cfg.max_open_trades_per_symbol, 1, 10, 1);
  let topSymbol = null;
  let topSymbolCount = 0;
  for (const [sym, cnt] of symbolCounts.entries()) {
    if (cnt > topSymbolCount) {
      topSymbolCount = cnt;
      topSymbol = sym;
    }
  }
  const topSymbolSharePct = totalEvaluated > 0 ? round2((topSymbolCount / totalEvaluated) * 100) : 0;

  if (
    totalEvaluated >= MIN_TUNING_SAMPLE &&
    currentMaxPerSymbol > 1 &&
    concurrency.sameSymbolOverlapCount >= 2 &&
    (concurrency.sameSymbolOverlapAvgR < 0 || concurrency.sameSymbolOverlapAvgR < avgR - 0.2)
  ) {
    tunes.push({
      id: 'max_per_symbol',
      category: 'risk',
      title: 'Cap Per-Symbol Exposure',
      shortBadge: `Max/Sym ${currentMaxPerSymbol}→1`,
      impactLabel: `Same-sym overlap ${concurrency.sameSymbolOverlapAvgR.toFixed(2)}R (${concurrency.sameSymbolOverlapCount} trades)`,
      headline: `Restrict Max Per Symbol from ${currentMaxPerSymbol} to 1`,
      detail: `Stacking multiple entries on the same symbol averaged ${concurrency.sameSymbolOverlapAvgR.toFixed(2)}R (top symbol ${topSymbol} = ${topSymbolSharePct.toFixed(0)}% of trades) — capping at 1/symbol eliminates single-asset concentration.`,
      confidence: concurrency.sameSymbolOverlapCount >= 4 ? 'high' : 'moderate',
      priority: 1,
      favorable: true,
      updates: { max_open_trades_per_symbol: 1 },
      changes: [{
        field: 'max_open_trades_per_symbol',
        label: 'Max / Symbol',
        category: 'risk',
        before: String(currentMaxPerSymbol),
        after: '1',
        beforeText: `${currentMaxPerSymbol}`,
        afterText: '1',
      }],
      metrics: {
        currentMaxPerSymbol,
        sameSymbolOverlapCount: concurrency.sameSymbolOverlapCount,
        sameSymbolOverlapAvgR: concurrency.sameSymbolOverlapAvgR,
        topSymbol,
        topSymbolSharePct,
      },
    });
  }

  // 3E. Breakeven Risk Release & Duration-Edge Synergy (`release_risk_on_est_pnl_be`)
  const beReleaseOn = Boolean(cfg.release_risk_on_est_pnl_be);
  const sortedWinDur = winDurList.slice().sort((a, b) => a - b);
  const sortedLossDur = lossDurList.slice().sort((a, b) => a - b);
  const medianWinDurMs = percentileOf(sortedWinDur, 0.5);
  const medianLossDurMs = percentileOf(sortedLossDur, 0.5);
  const durationEdgeInsight = slAnalysis?.durationEdgeInsight || null;

  if (
    totalEvaluated >= MIN_TUNING_SAMPLE &&
    !beReleaseOn &&
    zeroRiskProtectedRate >= 45 &&
    profitFactor >= 1.15 &&
    ((medianWinDurMs !== null && medianWinDurMs >= 30 * 60 * 1000) || concurrency.capHitPct >= 15 || recommendedAutoEnabled)
  ) {
    const winMinLabel = medianWinDurMs !== null ? `${Math.round(medianWinDurMs / 60000)}m` : 'long';
    tunes.push({
      id: 'be_risk_release',
      category: 'risk',
      title: 'Enable Breakeven Risk Release',
      shortBadge: 'BE Risk Release On (+0.1R)',
      impactLabel: `${zeroRiskProtectedRate.toFixed(0)}% reach BE · med win ${winMinLabel}`,
      headline: 'Release locked risk budget once trades pass +0.1R',
      detail: `${zeroRiskProtectedRate.toFixed(0)}% of trades reach breakeven/profit (median win hold ${winMinLabel}). Releasing risk budget at +0.1R frees strategy risk capacity and pairs directly with Zero-Risk Auto-Adjust.`,
      confidence: totalEvaluated >= 12 ? 'high' : 'moderate',
      priority: 3,
      favorable: true,
      updates: {
        release_risk_on_est_pnl_be: true,
        release_risk_est_pnl_mode: 'rr',
        release_risk_est_pnl_min_rr: 0.1,
      },
      changes: [
        { field: 'release_risk_on_est_pnl_be', label: 'BE Risk Release', category: 'risk', before: 'Off', after: 'On (+0.1R)', beforeText: 'Off', afterText: 'On (+0.1R)' },
      ],
      metrics: { zeroRiskProtectedRate, medianWinDurMs, medianLossDurMs },
    });
  }

  tunes.sort((a, b) => a.priority - b.priority);

  const recommendedTunesCount =
    (slotRecommendation.favorable ? 1 : 0) +
    (autoAdjustRecommendation.favorable ? 1 : 0) +
    tunes.length;

  return {
    totalEvaluated,
    confidence,
    winRate,
    profitFactor,
    avgR,
    zeroRiskProtectedRate,
    currentSlot,
    concurrency,
    slotRecommendation,
    autoAdjustRecommendation,
    tunes,
    recommendedTunesCount,
    durationInsight: durationEdgeInsight,
    diagnostics: {
      tpMode,
      isDynamicRr,
      medianWinMfeR: medianWinMfeR !== null ? round2(medianWinMfeR) : null,
      p65WinMfeR: p65WinMfeR !== null ? round2(p65WinMfeR) : null,
      avgWinMaeR,
      tpReachRate,
      nearMissRate,
      firstRungHitRate,
      firstRungNearMissRate,
      postRungAvgGivebackR,
      greenToRedRate,
      avgGivebackR,
      burstCount,
      burstLossRate,
      topSymbol,
      topSymbolSharePct,
      medianWinDurMs,
      medianLossDurMs,
    },
  };
}
