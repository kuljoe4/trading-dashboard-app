import { CONFIG_LIMITS } from '../constants/configLimits.js';

export const SL_SENSITIVITY_SCALES = [0.5, 0.65, 0.75, 1.0, 1.25];
export const MIN_FAVORABLE_SAMPLE = 8;

const TERMINAL_EXCLUDE = new Set(['OPEN', 'ENTRY_FAILED', 'CANCELLED', 'REJECTED']);
const SL_MIN_PCT = CONFIG_LIMITS.SL_DISTANCE_MIN ?? 0.1;
const SL_MAX_PCT = CONFIG_LIMITS.SL_DISTANCE_MAX ?? 10.0;

const clamp = (val, min, max) => Math.min(max, Math.max(min, val));
const round2 = (val) => Math.round((Number(val) || 0) * 100) / 100;
const round3 = (val) => Math.round((Number(val) || 0) * 1000) / 1000;

function medianOf(nums) {
  if (!nums || nums.length === 0) return null;
  const sorted = nums.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function formatHoldDuration(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return '—';
  const totalSec = Math.round(n / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const totalMin = Math.floor(totalSec / 60);
  if (totalMin < 60) {
    const remSec = totalSec % 60;
    return totalMin < 5 && remSec > 0 ? `${totalMin}m ${remSec}s` : `${totalMin}m`;
  }
  const hrs = Math.floor(totalMin / 60);
  const remMin = totalMin % 60;
  if (hrs < 24) return remMin > 0 ? `${hrs}h ${remMin}m` : `${hrs}h`;
  const days = Math.floor(hrs / 24);
  const remHrs = hrs % 24;
  return remHrs > 0 ? `${days}d ${remHrs}h` : `${days}d`;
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

/**
 * Extracts normalized R-unit excursion, fee drag, target R, and hold duration
 * from a closed trade in O(1) without mutating the input object.
 */
function normalizeTradeSample(t, fallbackTargetR = 2.0) {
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

  let exitR = Number(t.exit_rr);
  if (!Number.isFinite(exitR) || (exitR === 0 && pnl !== 0 && initialRiskUsdt > 0)) {
    exitR = initialRiskUsdt > 0 ? pnl / initialRiskUsdt : (pnl > 0 ? 1 : pnl < 0 ? -1 : 0);
  }
  // Guard extreme outliers caused by corrupted zero-risk records
  exitR = clamp(exitR, -10, 25);

  const isSlClosure = status === 'CLOSED_SL' || String(t.exit_reason || '').toUpperCase().includes('SL');
  const rawMinRr = Number(t.min_rr_achieved);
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
  const mfeR = clamp(
    Math.max(0, Number.isFinite(rawMaxRr) ? rawMaxRr : 0, exitR > 0 ? exitR : 0),
    0,
    25
  );

  const realizedFee = Math.abs(Number(t.realized_fee ?? t.commission ?? 0) || 0);
  const fundingFee = Math.abs(Number(t.funding_fee ?? 0) || 0);
  const totalFeeUsdt = realizedFee + fundingFee;
  const baseFeeR = initialRiskUsdt > 0 && totalFeeUsdt > 0
    ? clamp(totalFeeUsdt / initialRiskUsdt, 0, 0.6)
    : 0;

  let targetR = Number(t.tp_ratio ?? t.strategy_config?.tp_ratio);
  if (!Number.isFinite(targetR) || targetR <= 0) {
    const tpPrice = Number(t.tp ?? t.tp_price ?? 0);
    if (tpPrice > 0 && entryPrice > 0 && riskPerUnit > 0) {
      targetR = Math.abs(tpPrice - entryPrice) / riskPerUnit;
    } else {
      targetR = fallbackTargetR;
    }
  }
  targetR = clamp(targetR, 0.5, 10);

  const entryMs = parseTsMs(t.entry_ts ?? t.createdAt, t.entry_ts_ms);
  const exitMs = parseTsMs(t.exit_ts, t.exit_ts_ms);
  const durationMs = entryMs > 0 && exitMs > entryMs ? exitMs - entryMs : null;

  const rawTimeMae = t.time_to_mae_ms != null ? Number(t.time_to_mae_ms) : null;
  const rawTimeMfe = t.time_to_mfe_ms != null ? Number(t.time_to_mfe_ms) : null;
  const timeToMaeMs = rawTimeMae !== null && Number.isFinite(rawTimeMae) && rawTimeMae >= 0 ? rawTimeMae : null;
  const timeToMfeMs = rawTimeMfe !== null && Number.isFinite(rawTimeMfe) && rawTimeMfe >= 0 ? rawTimeMfe : null;
  const hasExactPath = timeToMaeMs !== null && timeToMfeMs !== null;

  const hasExcursionData =
    (Number.isFinite(rawMinRr) && rawMinRr !== 0) ||
    (Number.isFinite(rawMaxRr) && rawMaxRr !== 0) ||
    isSlClosure ||
    exitR !== 0;

  return {
    pnl,
    exitR,
    maeR,
    mfeR,
    baseFeeR,
    targetR,
    isSlClosure,
    isWin: exitR > 0,
    durationMs,
    timeToMaeMs,
    timeToMfeMs,
    hasExactPath,
    hasExcursionData,
  };
}

function summarizeScenario(scale, samples, mode, baseline) {
  const count = samples.length;
  if (count === 0) {
    return {
      scale,
      label: scale === 1 ? '1.0× (Current)' : `${scale}× SL`,
      winRate: 0,
      deltaWinRate: 0,
      profitFactor: 0,
      deltaPfPct: 0,
      avgR: 0,
      deltaAvgR: 0,
      totalR: 0,
      feeDragR: 0,
      clippedWinnersCount: 0,
      convertedWinnersCount: 0,
      estAvgDurationMs: null,
      isBaseline: scale === 1,
    };
  }

  let wins = 0;
  let grossWinR = 0;
  let grossLossR = 0;
  let totalR = 0;
  let totalFeeDragR = 0;
  let clippedWinnersCount = 0;
  let convertedWinnersCount = 0;
  let durSum = 0;
  let durCount = 0;

  for (let i = 0; i < count; i++) {
    const s = samples[i];
    const scaledFeeR = s.baseFeeR / scale;
    const extraFeeR = scaledFeeR - s.baseFeeR;
    totalFeeDragR += scaledFeeR;

    let simR = s.exitR;
    let estDur = s.durationMs;

    if (scale === 1) {
      simR = s.exitR;
    } else if (scale < 1) {
      const clippedBySl = s.maeR >= scale;
      if (mode === 'fixed_exit') {
        if (clippedBySl) {
          simR = -1.0 - extraFeeR;
          if (s.isWin) clippedWinnersCount += 1;
          if (s.timeToMaeMs !== null) estDur = s.timeToMaeMs;
          else if (s.durationMs !== null) estDur = s.durationMs * scale;
        } else {
          simR = s.exitR / scale - extraFeeR;
        }
      } else {
        // scaled_tp: TP stays at same R-multiple (e.g. 2R), which is k× closer in price
        const hitNewTp = s.mfeR >= s.targetR * scale;
        if (hitNewTp && clippedBySl) {
          // Disambiguate path order using exact excursion timestamps when present;
          // fall back conservatively to SL-first when historical timestamps are unavailable.
          const mfeFirst = s.hasExactPath && s.timeToMfeMs < s.timeToMaeMs;
          if (mfeFirst) {
            simR = s.targetR - extraFeeR;
            if (!s.isWin) convertedWinnersCount += 1;
            estDur = s.timeToMfeMs;
          } else {
            simR = -1.0 - extraFeeR;
            if (s.isWin) clippedWinnersCount += 1;
            if (s.timeToMaeMs !== null) estDur = s.timeToMaeMs;
            else if (s.durationMs !== null) estDur = s.durationMs * scale;
          }
        } else if (hitNewTp) {
          simR = s.targetR - extraFeeR;
          if (!s.isWin) convertedWinnersCount += 1;
          if (s.timeToMfeMs !== null) estDur = Math.min(s.durationMs ?? s.timeToMfeMs, s.timeToMfeMs);
          else if (s.durationMs !== null) estDur = s.durationMs * scale;
        } else if (clippedBySl) {
          simR = -1.0 - extraFeeR;
          if (s.isWin) clippedWinnersCount += 1;
          if (s.timeToMaeMs !== null) estDur = s.timeToMaeMs;
          else if (s.durationMs !== null) estDur = s.durationMs * scale;
        } else {
          simR = s.exitR / scale - extraFeeR;
        }
      }
    } else {
      // Widened SL (scale > 1): cannot know post-SL price path for already-stopped trades,
      // so keep stopped trades conservatively at scaled loss (-1/scale) without inventing reversals.
      if (s.isSlClosure) {
        simR = -Math.max(Math.abs(s.exitR), 1.0) / scale - extraFeeR;
      } else {
        simR = s.exitR / scale - extraFeeR;
      }
    }

    totalR += simR;
    if (simR > 0) {
      wins += 1;
      grossWinR += simR;
    } else if (simR < 0) {
      grossLossR += Math.abs(simR);
    }

    if (estDur !== null && Number.isFinite(estDur) && estDur >= 0) {
      durSum += estDur;
      durCount += 1;
    }
  }

  const winRate = (wins / count) * 100;
  const profitFactor = grossLossR > 0 ? grossWinR / grossLossR : (grossWinR > 0 ? 9.99 : 0);
  const avgR = totalR / count;
  const feeDragR = totalFeeDragR / count;

  const baseWr = baseline ? baseline.winRate : winRate;
  const basePf = baseline ? baseline.profitFactor : profitFactor;
  const baseAvgR = baseline ? baseline.avgR : avgR;

  const deltaPfPct = basePf > 0
    ? ((profitFactor - basePf) / basePf) * 100
    : (profitFactor > 0 ? 100 : 0);

  return {
    scale,
    label: scale === 1 ? '1.0× (Current)' : `${scale}× SL`,
    winRate: round2(winRate),
    deltaWinRate: round2(winRate - baseWr),
    profitFactor: round2(Math.min(profitFactor, 99.99)),
    deltaPfPct: round2(deltaPfPct),
    avgR: round3(avgR),
    deltaAvgR: round3(avgR - baseAvgR),
    totalR: round2(totalR),
    feeDragR: round3(feeDragR),
    clippedWinnersCount,
    convertedWinnersCount,
    estAvgDurationMs: durCount > 0 ? Math.round(durSum / durCount) : null,
    isBaseline: scale === 1,
  };
}

function buildDurationBuckets(samples) {
  const validDurations = [];
  const winDurations = [];
  const lossDurations = [];
  let timeToMfeSum = 0;
  let timeToMfeCount = 0;
  let timeToMaeSum = 0;
  let timeToMaeCount = 0;

  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (s.durationMs !== null) {
      validDurations.push(s.durationMs);
      if (s.isWin) winDurations.push(s.durationMs);
      else if (s.exitR < 0) lossDurations.push(s.durationMs);
    }
    if (s.timeToMfeMs !== null) {
      timeToMfeSum += s.timeToMfeMs;
      timeToMfeCount += 1;
    }
    if (s.timeToMaeMs !== null) {
      timeToMaeSum += s.timeToMaeMs;
      timeToMaeCount += 1;
    }
  }

  const medianDurationMs = medianOf(validDurations);
  const medianWinDurationMs = medianOf(winDurations);
  const medianLossDurationMs = medianOf(lossDurations);
  const avgDurationMs = validDurations.length > 0
    ? Math.round(validDurations.reduce((a, b) => a + b, 0) / validDurations.length)
    : null;
  const avgTimeToMfeMs = timeToMfeCount > 0 ? Math.round(timeToMfeSum / timeToMfeCount) : null;
  const avgTimeToMaeMs = timeToMaeCount > 0 ? Math.round(timeToMaeSum / timeToMaeCount) : null;

  const MIN = 60_000;
  const HR = 3_600_000;

  let specs;
  if (medianDurationMs !== null && medianDurationMs < 15 * MIN) {
    specs = [
      { id: 'b0', label: '< 2m', min: 0, max: 2 * MIN },
      { id: 'b1', label: '2–5m', min: 2 * MIN, max: 5 * MIN },
      { id: 'b2', label: '5–15m', min: 5 * MIN, max: 15 * MIN },
      { id: 'b3', label: '15–45m', min: 15 * MIN, max: 45 * MIN },
      { id: 'b4', label: '45m+', min: 45 * MIN, max: Infinity },
    ];
  } else if (medianDurationMs !== null && medianDurationMs >= 2 * HR) {
    specs = [
      { id: 'b0', label: '< 30m', min: 0, max: 30 * MIN },
      { id: 'b1', label: '30m–2h', min: 30 * MIN, max: 2 * HR },
      { id: 'b2', label: '2–6h', min: 2 * HR, max: 6 * HR },
      { id: 'b3', label: '6–24h', min: 6 * HR, max: 24 * HR },
      { id: 'b4', label: '24h+', min: 24 * HR, max: Infinity },
    ];
  } else {
    specs = [
      { id: 'b0', label: '< 10m', min: 0, max: 10 * MIN },
      { id: 'b1', label: '10–30m', min: 10 * MIN, max: 30 * MIN },
      { id: 'b2', label: '30–60m', min: 30 * MIN, max: 60 * MIN },
      { id: 'b3', label: '1–3h', min: 60 * MIN, max: 3 * HR },
      { id: 'b4', label: '3h+', min: 3 * HR, max: Infinity },
    ];
  }

  const acc = specs.map((spec) => ({
    ...spec,
    count: 0,
    wins: 0,
    grossWinR: 0,
    grossLossR: 0,
    totalR: 0,
    maeSum: 0,
  }));

  for (let i = 0; i < samples.length; i++) {
    const s = samples[i];
    if (s.durationMs === null) continue;
    for (let b = 0; b < acc.length; b++) {
      if (s.durationMs >= acc[b].min && s.durationMs < acc[b].max) {
        const bucket = acc[b];
        bucket.count += 1;
        bucket.totalR += s.exitR;
        bucket.maeSum += s.maeR;
        if (s.exitR > 0) {
          bucket.wins += 1;
          bucket.grossWinR += s.exitR;
        } else if (s.exitR < 0) {
          bucket.grossLossR += Math.abs(s.exitR);
        }
        break;
      }
    }
  }

  const buckets = acc.map((b) => ({
    id: b.id,
    label: b.label,
    count: b.count,
    winRate: b.count > 0 ? round2((b.wins / b.count) * 100) : 0,
    profitFactor: b.grossLossR > 0
      ? round2(Math.min(b.grossWinR / b.grossLossR, 99.99))
      : (b.grossWinR > 0 ? 9.99 : 0),
    avgR: b.count > 0 ? round3(b.totalR / b.count) : 0,
    avgMaeR: b.count > 0 ? round2(b.maeSum / b.count) : 0,
  }));

  // Compute early-half vs late-half PF decay signal
  let durationEdgeInsight = null;
  if (validDurations.length >= 6 && medianWinDurationMs !== null && medianLossDurationMs !== null) {
    const ratio = medianLossDurationMs / Math.max(1, medianWinDurationMs);
    if (ratio >= 1.45) {
      durationEdgeInsight = {
        tone: 'amber',
        headline: `Losers linger ${ratio.toFixed(1)}× longer than winners`,
        detail: `Median win resolves in ${formatHoldDuration(medianWinDurationMs)} vs ${formatHoldDuration(medianLossDurationMs)} for losses — time decay is dragging Profit Factor.`,
      };
    } else if (ratio <= 0.68) {
      durationEdgeInsight = {
        tone: 'green',
        headline: `Winners run ${(1 / ratio).toFixed(1)}× longer than losses`,
        detail: `Losses cut fast (${formatHoldDuration(medianLossDurationMs)}) while winners develop (${formatHoldDuration(medianWinDurationMs)}). Avoid over-tightening SL if winners dip early.`,
      };
    } else {
      durationEdgeInsight = {
        tone: 'neutral',
        headline: 'Balanced winner vs. loser hold time',
        detail: `Median win (${formatHoldDuration(medianWinDurationMs)}) and loss (${formatHoldDuration(medianLossDurationMs)}) hold durations are similar.`,
      };
    }
  }

  return {
    buckets,
    avgDurationMs,
    medianDurationMs,
    medianWinDurationMs,
    medianLossDurationMs,
    avgTimeToMfeMs,
    avgTimeToMaeMs,
    durationEdgeInsight,
  };
}

/**
 * Computes a strictly bounded, allowlisted Stop Loss config adjustment plan
 * for scaling a strategy's SL distance by `scale` (e.g. 0.5 or 0.75).
 * Never mutates input config; clamps all percentages inside [SL_MIN_PCT, SL_MAX_PCT].
 */
export function computeSlAdjustmentPlan(strategyCfg = {}, rawScale = 0.5) {
  const scale = Number(rawScale);
  if (!Number.isFinite(scale) || scale < 0.25 || scale > 2.0 || Math.abs(scale - 1) < 0.01) {
    return {
      supported: false,
      hasChange: false,
      scale: 1,
      slType: strategyCfg?.sl_type || 'pct',
      updates: {},
      changes: [],
      summary: 'No SL change',
      clamped: false,
    };
  }

  const slType = String(strategyCfg?.sl_type || 'pct');
  const updates = {};
  const changes = [];
  let clamped = false;

  const scalePct = (val) => {
    const raw = round2(val * scale);
    const bounded = clamp(raw, SL_MIN_PCT, SL_MAX_PCT);
    if (Math.abs(bounded - raw) > 1e-6) clamped = true;
    return bounded;
  };

  if (slType === 'pct' || !strategyCfg?.sl_type) {
    const rawCurrent = Number(strategyCfg?.sl_distance_pct);
    const currentVal = Number.isFinite(rawCurrent) && rawCurrent > 0
      ? rawCurrent
      : CONFIG_LIMITS.SL_DISTANCE_DEFAULT;
    const nextVal = scalePct(currentVal);
    if (Math.abs(nextVal - currentVal) >= 0.01) {
      updates.sl_distance_pct = nextVal;
      changes.push({
        field: 'sl_distance_pct',
        label: 'Fixed SL',
        before: currentVal,
        after: nextVal,
        beforeText: `${currentVal}%`,
        afterText: `${nextVal}%`,
      });
    }
  } else if (slType === 'trailing') {
    if (strategyCfg?.trailing_stop_type === 'rr') {
      return {
        supported: false,
        hasChange: false,
        scale,
        slType,
        updates: {},
        changes: [],
        summary: 'R-based trailing SL cannot be % scaled',
        clamped: false,
      };
    }
    const rawCurrent = Number(strategyCfg?.trailing_stop_distance_pct);
    const currentVal = Number.isFinite(rawCurrent) && rawCurrent > 0 ? rawCurrent : 1.0;
    const nextVal = scalePct(currentVal);
    if (Math.abs(nextVal - currentVal) >= 0.01) {
      updates.trailing_stop_distance_pct = nextVal;
      changes.push({
        field: 'trailing_stop_distance_pct',
        label: 'Trailing SL',
        before: currentVal,
        after: nextVal,
        beforeText: `${currentVal}%`,
        afterText: `${nextVal}%`,
      });
    }
  } else if (slType === 'lookback_low/high' || slType === 'streak_extreme' || slType === 'supertrend') {
    const rawMin = Number(strategyCfg?.sl_min_pct);
    const rawMax = Number(strategyCfg?.sl_max_pct);
    const hasMin = strategyCfg?.sl_min_pct !== '' && strategyCfg?.sl_min_pct != null && Number.isFinite(rawMin) && rawMin > 0;
    const hasMax = strategyCfg?.sl_max_pct !== '' && strategyCfg?.sl_max_pct != null && Number.isFinite(rawMax) && rawMax > 0;

    if (!hasMin && !hasMax) {
      return {
        supported: false,
        hasChange: false,
        scale,
        slType,
        updates: {},
        changes: [],
        summary: 'Dynamic structural SL has no explicit % bounds to scale',
        clamped: false,
      };
    }

    let nextMin = hasMin ? scalePct(rawMin) : null;
    let nextMax = hasMax ? scalePct(rawMax) : null;
    if (nextMin !== null && nextMax !== null && nextMin > nextMax) {
      nextMin = nextMax;
      clamped = true;
    }

    if (hasMax && Math.abs(nextMax - rawMax) >= 0.01) {
      updates.sl_max_pct = nextMax;
      changes.push({
        field: 'sl_max_pct',
        label: 'Max SL Cap',
        before: rawMax,
        after: nextMax,
        beforeText: `${rawMax}%`,
        afterText: `${nextMax}%`,
      });
    }
    if (hasMin && Math.abs(nextMin - rawMin) >= 0.01) {
      updates.sl_min_pct = nextMin;
      changes.push({
        field: 'sl_min_pct',
        label: 'Min SL Floor',
        before: rawMin,
        after: nextMin,
        beforeText: `${rawMin}%`,
        afterText: `${nextMin}%`,
      });
    }
  } else {
    return {
      supported: false,
      hasChange: false,
      scale,
      slType,
      updates: {},
      changes: [],
      summary: `SL type "${slType}" not auto-scalable`,
      clamped: false,
    };
  }

  const hasChange = changes.length > 0;
  const summary = hasChange
    ? changes.map((c) => `${c.label} ${c.beforeText} → ${c.afterText}`).join(' · ')
    : `Already at ${SL_MIN_PCT}% minimum SL floor`;

  return {
    supported: true,
    hasChange,
    scale,
    slType,
    updates,
    changes,
    summary,
    clamped,
  };
}

/**
 * Safely applies only allowlisted SL numeric updates from an SL adjustment plan onto a config clone.
 */
export function applySlAdjustmentToConfig(cfg = {}, slAdjustment = null) {
  const base = cfg && typeof cfg === 'object' ? { ...cfg } : {};
  if (!slAdjustment || !slAdjustment.updates || typeof slAdjustment.updates !== 'object') {
    return base;
  }

  const ALLOWED_SL_FIELDS = ['sl_distance_pct', 'sl_min_pct', 'sl_max_pct', 'trailing_stop_distance_pct'];
  for (let i = 0; i < ALLOWED_SL_FIELDS.length; i++) {
    const key = ALLOWED_SL_FIELDS[i];
    if (Object.prototype.hasOwnProperty.call(slAdjustment.updates, key)) {
      const val = Number(slAdjustment.updates[key]);
      if (Number.isFinite(val)) {
        base[key] = clamp(round2(val), SL_MIN_PCT, SL_MAX_PCT);
      }
    }
  }
  if (
    base.sl_min_pct != null &&
    base.sl_max_pct != null &&
    Number(base.sl_min_pct) > Number(base.sl_max_pct)
  ) {
    base.sl_min_pct = base.sl_max_pct;
  }
  return base;
}

/**
 * Single-pass O(N) Stop-Loss Sensitivity & Duration-vs-Profit-Factor analyzer.
 *
 * Evaluates counterfactual SL scaling (0.5×, 0.65×, 0.75×, 1.0×, 1.25×) with:
 *  - Exact scaled fee drag (1/k notional at constant $ risk)
 *  - Path-order disambiguation via `time_to_mae_ms` vs `time_to_mfe_ms` (conservative fallback otherwise)
 *  - Both `scaled_tp` (Same R-Multiple TP) and `fixed_exit` (Fixed Exit Price) modes
 *  - Trade Hold Duration vs. Win Rate & Profit Factor buckets
 *  - Strict statistical favorable gate for "Promote with SL Change"
 */
export function analyzeSlSensitivityAndDuration(
  trades = [],
  strategyConfig = {},
  options = {}
) {
  const mode = options.mode === 'fixed_exit' ? 'fixed_exit' : 'scaled_tp';
  const scales = Array.isArray(options.scales) && options.scales.length > 0
    ? options.scales
    : SL_SENSITIVITY_SCALES;
  const fallbackTargetR = Number(strategyConfig?.tp_ratio) > 0
    ? Number(strategyConfig.tp_ratio)
    : 2.0;

  const safeTrades = Array.isArray(trades) ? trades : [];
  const samples = [];
  let exactPathCount = 0;
  let maeSum = 0;
  let mfeSum = 0;
  let winMaeSum = 0;
  let winCount = 0;

  for (let i = 0; i < safeTrades.length; i++) {
    const sample = normalizeTradeSample(safeTrades[i], fallbackTargetR);
    if (!sample) continue;
    samples.push(sample);
    if (sample.hasExactPath) exactPathCount += 1;
    maeSum += sample.maeR;
    mfeSum += sample.mfeR;
    if (sample.isWin) {
      winMaeSum += sample.maeR;
      winCount += 1;
    }
  }

  const totalEvaluated = samples.length;
  const baselineScenario = summarizeScenario(1.0, samples, mode, null);
  const scenarios = scales.map((scale) =>
    scale === 1.0 ? baselineScenario : summarizeScenario(scale, samples, mode, baselineScenario)
  );

  // Also compute scaled_tp recommendation consistently regardless of current UI display mode
  const evalScenarios = mode === 'scaled_tp'
    ? scenarios
    : [0.5, 0.65, 0.75].map((k) => summarizeScenario(k, samples, 'scaled_tp', baselineScenario));

  const durationAnalysis = buildDurationBuckets(samples);

  // Pick best tightening candidate (k < 1.0) that passes strict statistical & fee-adjusted gate
  let bestCandidate = null;
  let bestSlPlan = null;
  const tighteningCandidates = evalScenarios.filter((s) => s.scale < 1.0);

  for (let i = 0; i < tighteningCandidates.length; i++) {
    const cand = tighteningCandidates[i];
    const pfImproves =
      cand.profitFactor >= 1.15 &&
      (cand.profitFactor >= baselineScenario.profitFactor * 1.1 ||
        (baselineScenario.profitFactor < 1.0 && cand.profitFactor >= 1.15));
    const avgRImproves = cand.avgR > baselineScenario.avgR + 0.05;
    const wrStable = cand.winRate >= baselineScenario.winRate - 5;
    const feeAcceptable = cand.feeDragR <= 0.35;

    if (totalEvaluated >= MIN_FAVORABLE_SAMPLE && pfImproves && avgRImproves && wrStable && feeAcceptable) {
      const plan = computeSlAdjustmentPlan(strategyConfig, cand.scale);
      if (
        !bestCandidate ||
        cand.avgR > bestCandidate.avgR ||
        (Math.abs(cand.avgR - bestCandidate.avgR) < 0.01 && cand.profitFactor > bestCandidate.profitFactor)
      ) {
        bestCandidate = cand;
        bestSlPlan = plan;
      }
    }
  }

  const pathCoveragePct = totalEvaluated > 0 ? Math.round((exactPathCount / totalEvaluated) * 100) : 0;
  const confidence = totalEvaluated < MIN_FAVORABLE_SAMPLE
    ? 'low'
    : pathCoveragePct >= 60 && totalEvaluated >= 20
      ? 'high'
      : 'moderate';

  let recommendation;
  if (totalEvaluated < MIN_FAVORABLE_SAMPLE) {
    recommendation = {
      favorable: false,
      recommendedScale: null,
      confidence: 'low',
      headline: `Need ${MIN_FAVORABLE_SAMPLE}+ closed trades (${totalEvaluated} available)`,
      detail: 'Sample size is too small to safely recommend tightening Stop Loss distance.',
      bestScenario: null,
      slPlan: null,
      canApplyToConfig: false,
    };
  } else if (bestCandidate) {
    const canApplyToConfig = Boolean(bestSlPlan?.supported && bestSlPlan?.hasChange);
    recommendation = {
      favorable: true,
      recommendedScale: bestCandidate.scale,
      confidence,
      headline: `${bestCandidate.scale}× SL improves Profit Factor (${baselineScenario.profitFactor.toFixed(2)} → ${bestCandidate.profitFactor.toFixed(2)})`,
      detail: `After scaled fee drag (${bestCandidate.feeDragR.toFixed(2)}R), Win Rate shifts ${bestCandidate.deltaWinRate >= 0 ? '+' : ''}${bestCandidate.deltaWinRate.toFixed(1)}% and expectancy rises ${bestCandidate.deltaAvgR >= 0 ? '+' : ''}${bestCandidate.deltaAvgR.toFixed(2)}R/trade.`,
      bestScenario: bestCandidate,
      slPlan: bestSlPlan,
      canApplyToConfig,
    };
  } else {
    const halfScenario = evalScenarios.find((s) => s.scale === 0.5) || tighteningCandidates[0];
    const clipPct = winCount > 0 && halfScenario
      ? Math.round((halfScenario.clippedWinnersCount / winCount) * 100)
      : 0;
    const feeIssue = halfScenario && halfScenario.feeDragR > 0.25;
    recommendation = {
      favorable: false,
      recommendedScale: null,
      confidence,
      headline: 'Keep current 1.0× SL distance',
      detail: feeIssue
        ? `Tighter stops inflate fee drag to ${halfScenario.feeDragR.toFixed(2)}R per trade, erasing edge.`
        : clipPct >= 35
          ? `Halving SL clips ${clipPct}% of winning trades during normal early drawdown before target.`
          : 'No tightened SL scale improves fee-adjusted expectancy and Profit Factor by ≥10%.',
      bestScenario: null,
      slPlan: null,
      canApplyToConfig: false,
    };
  }

  return {
    mode,
    baseline: {
      tradesCount: totalEvaluated,
      winRate: baselineScenario.winRate,
      profitFactor: baselineScenario.profitFactor,
      avgR: baselineScenario.avgR,
      totalR: baselineScenario.totalR,
      feeDragR: baselineScenario.feeDragR,
      avgMaeR: totalEvaluated > 0 ? round2(maeSum / totalEvaluated) : 0,
      avgMfeR: totalEvaluated > 0 ? round2(mfeSum / totalEvaluated) : 0,
      avgWinnerMaeR: winCount > 0 ? round2(winMaeSum / winCount) : 0,
      exactPathCount,
      pathCoveragePct,
      avgDurationMs: durationAnalysis.avgDurationMs,
      medianDurationMs: durationAnalysis.medianDurationMs,
      medianWinDurationMs: durationAnalysis.medianWinDurationMs,
      medianLossDurationMs: durationAnalysis.medianLossDurationMs,
      avgTimeToMfeMs: durationAnalysis.avgTimeToMfeMs,
      avgTimeToMaeMs: durationAnalysis.avgTimeToMaeMs,
    },
    scenarios,
    durationBuckets: durationAnalysis.buckets,
    durationEdgeInsight: durationAnalysis.durationEdgeInsight,
    recommendation,
  };
}

export function getTradeSessionId(trade) {
  if (!trade || typeof trade !== 'object') return '';
  const raw = trade.sessionId ?? trade.session_id ?? '';
  return raw ? String(raw).trim() : '';
}

export function getTradeStrategyLabel(trade) {
  if (!trade || typeof trade !== 'object') return 'Momentum Strategy';
  return (
    String(
      trade.strategy_label ||
        trade.strategyLabel ||
        trade.strategy_config?.strategy_label ||
        'Momentum Strategy',
    ).trim() || 'Momentum Strategy'
  );
}

export function formatSessionOptionLabel(session, closedCount = 0, netPnl = 0) {
  const isActive = Boolean(session && (session.status === 'active' || !session.endTime));
  const rawStart = session?.startTimeMs || session?.startTime || session?.createdAt || session?.latestExitMs || 0;
  let datePart = '';
  if (rawStart) {
    const dt = new Date(rawStart);
    if (Number.isFinite(dt.getTime())) {
      datePart = dt.toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      });
    }
  }
  const idPart = session?.id ? String(session.id).slice(0, 6) : 'Session';
  const head = datePart || `Session ${idPart}`;
  const pnlNum = Number(netPnl) || 0;
  const pnlStr = `${pnlNum >= 0 ? '+' : '-'}$${Math.abs(pnlNum).toFixed(0)}`;
  const activeTag = isActive ? ' · Live' : '';
  return `${head}${activeTag} · ${closedCount}t (${pnlStr})`;
}

export function resolveSessionStrategyConfig(
  selectedSession,
  strategyLabel = 'ALL',
  strategyConfigsByLabel = null,
  fallbackConfig = {},
) {
  const sessionCfg =
    selectedSession && selectedSession.config && typeof selectedSession.config === 'object'
      ? selectedSession.config
      : null;

  if (sessionCfg) {
    if (strategyLabel && strategyLabel !== 'ALL') {
      const variants = Array.isArray(sessionCfg.strategy_variants) ? sessionCfg.strategy_variants : [];
      const matchedVariant = variants.find(
        (v) => v && String(v.strategy_label || '').trim() === strategyLabel,
      );
      if (matchedVariant) {
        return {
          ...sessionCfg,
          ...matchedVariant,
          signal_params: {
            ...(sessionCfg.signal_params || {}),
            ...(matchedVariant.signal_params || {}),
          },
          signal_timeframes: {
            ...(sessionCfg.signal_timeframes || {}),
            ...(matchedVariant.signal_timeframes || {}),
          },
        };
      }
      const baseLabel = String(sessionCfg.strategy_label || 'Momentum Strategy').trim();
      if (baseLabel === strategyLabel) {
        return sessionCfg;
      }
    } else {
      return sessionCfg;
    }
  }

  if (
    strategyLabel &&
    strategyLabel !== 'ALL' &&
    strategyConfigsByLabel &&
    strategyConfigsByLabel[strategyLabel]
  ) {
    return strategyConfigsByLabel[strategyLabel];
  }

  return sessionCfg || fallbackConfig || {};
}

/**
 * Filters closed trades for SL Sensitivity & Duration vs. Profit Factor by:
 * 1) Optional custom `maxSessions` cap (restricting both session options and trade pool to the top N sessions)
 * 2) Optional `sessionId` ('ALL' or a specific session ID)
 * 3) Optional `strategyLabel` ('ALL' or a strategy label, dynamically scoped to the selected session)
 */
export function filterSlSensitivityScope({
  trades = [],
  sessions = [],
  sessionId = 'ALL',
  strategyLabel = 'ALL',
  maxSessions = null,
} = {}) {
  const rawTrades = Array.isArray(trades) ? trades : [];
  const closedTrades = [];
  const statsBySessionId = new Map();

  for (let i = 0; i < rawTrades.length; i++) {
    const t = rawTrades[i];
    if (!t || t.status === 'OPEN' || t.status === 'ENTRY_FAILED') continue;
    closedTrades.push(t);
    const sid = getTradeSessionId(t);
    if (!sid) continue;
    let entry = statsBySessionId.get(sid);
    if (!entry) {
      entry = { count: 0, pnl: 0, latestTs: 0 };
      statsBySessionId.set(sid, entry);
    }
    entry.count += 1;
    entry.pnl += Number(t.pnl) || 0;
    const exitTs =
      Number(t.exit_ts_ms) ||
      (t.exit_ts ? Date.parse(t.exit_ts) : 0) ||
      Number(t.entry_ts_ms) ||
      (t.entry_ts ? Date.parse(t.entry_ts) : 0) ||
      0;
    if (exitTs > entry.latestTs) entry.latestTs = exitTs;
  }

  const parsedMax =
    maxSessions !== null &&
    maxSessions !== undefined &&
    maxSessions !== 'AUTO' &&
    maxSessions !== 'ALL' &&
    Number.isFinite(Number(maxSessions)) &&
    Number(maxSessions) >= 1
      ? Math.min(Math.max(Math.round(Number(maxSessions)), 1), 500)
      : null;

  const rawSessions = Array.isArray(sessions) ? sessions.filter((s) => s && s.id) : [];
  const orderedSessions = [];
  const seenSessionIds = new Set();

  if (rawSessions.length > 0) {
    for (let i = 0; i < rawSessions.length; i++) {
      const s = rawSessions[i];
      const sid = String(s.id);
      if (seenSessionIds.has(sid)) continue;
      seenSessionIds.add(sid);
      orderedSessions.push(s);
    }
    // Only append trade-only sessions when not capped by an explicit numeric session limit
    if (parsedMax === null) {
      const extraSessions = [];
      for (const [sid, st] of statsBySessionId.entries()) {
        if (!seenSessionIds.has(sid)) {
          seenSessionIds.add(sid);
          extraSessions.push({
            id: sid,
            startTimeMs: st.latestTs,
            latestExitMs: st.latestTs,
            totalPnl: st.pnl,
            status: 'closed',
          });
        }
      }
      extraSessions.sort((a, b) => (b.startTimeMs || 0) - (a.startTimeMs || 0));
      for (let i = 0; i < extraSessions.length; i++) orderedSessions.push(extraSessions[i]);
    }
  } else {
    // Standalone fallback when only trades are passed without a session list
    for (const [sid, st] of statsBySessionId.entries()) {
      orderedSessions.push({
        id: sid,
        startTimeMs: st.latestTs,
        latestExitMs: st.latestTs,
        totalPnl: st.pnl,
        status: 'closed',
      });
    }
    orderedSessions.sort((a, b) => (b.startTimeMs || 0) - (a.startTimeMs || 0));
  }

  const effectiveSessions =
    parsedMax !== null ? orderedSessions.slice(0, parsedMax) : orderedSessions;

  const allowedSessionIdSet =
    parsedMax !== null ? new Set(effectiveSessions.map((s) => String(s.id))) : null;

  let poolTrades;
  if (allowedSessionIdSet && effectiveSessions.length > 0) {
    poolTrades = [];
    for (let i = 0; i < closedTrades.length; i++) {
      const t = closedTrades[i];
      const sid = getTradeSessionId(t);
      if (sid && allowedSessionIdSet.has(sid)) {
        poolTrades.push(t);
      }
    }
  } else {
    poolTrades = closedTrades;
  }

  const requestedSessionId = sessionId && sessionId !== 'ALL' ? String(sessionId) : 'ALL';
  const sessionMap = new Map();
  const sessionOptions = [];

  for (let i = 0; i < effectiveSessions.length; i++) {
    const s = effectiveSessions[i];
    const sid = String(s.id);
    const st = statsBySessionId.get(sid);
    const closedCount = st ? st.count : 0;
    const netPnl = st ? st.pnl : Number(s.totalPnl) || 0;
    sessionMap.set(sid, s);
    if (closedCount > 0 || sid === requestedSessionId) {
      sessionOptions.push({
        id: sid,
        session: s,
        count: closedCount,
        pnl: netPnl,
        isActive: Boolean(s.status === 'active' || !s.endTime),
        label: formatSessionOptionLabel(s, closedCount, netPnl),
      });
    }
  }

  const effectiveSessionId =
    requestedSessionId !== 'ALL' && sessionOptions.some((o) => o.id === requestedSessionId)
      ? requestedSessionId
      : 'ALL';

  const selectedSession =
    effectiveSessionId !== 'ALL' ? sessionMap.get(effectiveSessionId) || null : null;

  let sessionScopedTrades;
  if (effectiveSessionId === 'ALL') {
    sessionScopedTrades = poolTrades;
  } else {
    sessionScopedTrades = [];
    for (let i = 0; i < poolTrades.length; i++) {
      const t = poolTrades[i];
      if (getTradeSessionId(t) === effectiveSessionId) {
        sessionScopedTrades.push(t);
      }
    }
  }

  // Strategy options are dynamically scoped to the selected session so per-(session + strategy) slicing is exact
  const strategyCounts = new Map();
  for (let i = 0; i < sessionScopedTrades.length; i++) {
    const t = sessionScopedTrades[i];
    const lbl = getTradeStrategyLabel(t);
    let entry = strategyCounts.get(lbl);
    if (!entry) {
      entry = { label: lbl, count: 0, pnl: 0 };
      strategyCounts.set(lbl, entry);
    }
    entry.count += 1;
    entry.pnl += Number(t.pnl) || 0;
  }
  const strategyOptions = Array.from(strategyCounts.values()).sort((a, b) => b.count - a.count);

  const requestedStrategy = strategyLabel && strategyLabel !== 'ALL' ? String(strategyLabel) : 'ALL';
  const effectiveStrategyLabel =
    requestedStrategy !== 'ALL' && strategyOptions.some((o) => o.label === requestedStrategy)
      ? requestedStrategy
      : 'ALL';

  let scopedTrades;
  if (effectiveStrategyLabel === 'ALL') {
    scopedTrades = sessionScopedTrades;
  } else {
    scopedTrades = [];
    for (let i = 0; i < sessionScopedTrades.length; i++) {
      const t = sessionScopedTrades[i];
      if (getTradeStrategyLabel(t) === effectiveStrategyLabel) {
        scopedTrades.push(t);
      }
    }
  }

  return {
    poolTrades,
    sessionScopedTrades,
    scopedTrades,
    sessionOptions,
    strategyOptions,
    effectiveSessionId,
    effectiveStrategyLabel,
    selectedSession,
    appliedSessionLimit: parsedMax,
    totalAvailableSessions: orderedSessions.length,
  };
}

