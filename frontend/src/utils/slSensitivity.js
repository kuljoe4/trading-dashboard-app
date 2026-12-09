import { CONFIG_LIMITS } from '../constants/configLimits.js';

export const SL_SENSITIVITY_SCALES = [0.5, 0.65, 0.75, 1.0, 1.25];
export const MIN_FAVORABLE_SAMPLE = 8;

export const SL_LOOKBACK_TIMEFRAMES = ['1m', '3m', '5m', '15m', '30m', '1h', '2h', '4h', '6h', '8h', '12h', '1d'];
export const SL_LOOKBACK_UI_TIMEFRAMES = ['1m', '3m', '5m', '15m', '30m', '1h', '4h', '1d'];
export const SL_LOOKBACK_PERIOD_MIN = 0;
export const SL_LOOKBACK_PERIOD_MAX = 200;
export const ALLOWED_SL_ADJUSTMENT_FIELDS = [
  'sl_type',
  'sl_distance_pct',
  'sl_min_pct',
  'sl_max_pct',
  'trailing_stop_distance_pct',
  'sl_lookback_period',
  'sl_lookback_timeframe',
];

const SL_LOOKBACK_TF_SET = new Set(SL_LOOKBACK_TIMEFRAMES);
const TIMEFRAME_MINUTES = {
  '1m': 1,
  '3m': 3,
  '5m': 5,
  '15m': 15,
  '30m': 30,
  '1h': 60,
  '2h': 120,
  '4h': 240,
  '6h': 360,
  '8h': 480,
  '12h': 720,
  '1d': 1440,
};
// Empirical extreme-range scaling exponent: N-bar high/low range scales slightly below sqrt(T)
const LOOKBACK_RANGE_EXPONENT = 0.45;

const FLAG_WIN = 1;
const FLAG_SL_CLOSURE = 2;
const FLAG_EXACT_PATH = 4;

const TERMINAL_EXCLUDE = new Set(['OPEN', 'ENTRY_FAILED', 'CANCELLED', 'REJECTED']);
const SL_MIN_PCT = CONFIG_LIMITS.SL_DISTANCE_MIN ?? 0.1;
const SL_MAX_PCT = CONFIG_LIMITS.SL_DISTANCE_MAX ?? 10.0;

const clamp = (val, min, max) => Math.min(max, Math.max(min, val));
const clampInt = (val, min, max, fallback) => {
  const n = Math.round(Number(val));
  if (!Number.isFinite(n)) return fallback;
  return clamp(n, min, max);
};
const round2 = (val) => Math.round((Number(val) || 0) * 100) / 100;
const round3 = (val) => Math.round((Number(val) || 0) * 1000) / 1000;

function medianOf(nums) {
  if (!nums || nums.length === 0) return null;
  const sorted = nums.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function resolveLookbackTimeframe(strategyCfg = {}) {
  const rawSlTf = String(strategyCfg?.sl_lookback_timeframe || '').trim();
  if (rawSlTf && rawSlTf !== 'default' && SL_LOOKBACK_TF_SET.has(rawSlTf)) return rawSlTf;
  const rawScanTf = String(strategyCfg?.scan_interval || '').trim();
  if (rawScanTf && SL_LOOKBACK_TF_SET.has(rawScanTf)) return rawScanTf;
  return '5m';
}

function effectiveLookbackBars(period) {
  const p = clampInt(period, SL_LOOKBACK_PERIOD_MIN, SL_LOOKBACK_PERIOD_MAX, 5);
  return p === 0 ? 0.5 : p;
}

export function resolveBaselineLookback(strategyCfg = {}, medianDurationMs = null) {
  const slType = String(strategyCfg?.sl_type || 'pct');
  const isLookbackSl = slType === 'lookback_low/high';
  const timeframe = resolveLookbackTimeframe(strategyCfg);
  const tfMin = TIMEFRAME_MINUTES[timeframe] || 5;

  const hasExplicitPeriod =
    strategyCfg?.sl_lookback_period !== undefined &&
    strategyCfg?.sl_lookback_period !== null &&
    strategyCfg?.sl_lookback_period !== '' &&
    Number.isFinite(Number(strategyCfg.sl_lookback_period));

  let period;
  let inferred = false;
  if (isLookbackSl || hasExplicitPeriod) {
    period = clampInt(strategyCfg?.sl_lookback_period, SL_LOOKBACK_PERIOD_MIN, SL_LOOKBACK_PERIOD_MAX, 5);
  } else if (Number.isFinite(medianDurationMs) && medianDurationMs > 0) {
    const durMin = medianDurationMs / 60_000;
    period = clampInt(Math.round((durMin / Math.max(1, tfMin)) * 0.65), 3, 15, 5);
    inferred = true;
  } else {
    period = 5;
    inferred = true;
  }

  return {
    slType,
    isLookbackSl,
    period,
    timeframe,
    tfMin,
    horizonMin: effectiveLookbackBars(period) * tfMin,
    inferred,
  };
}

export function estimateLookbackScale(candidatePeriod, candidateTf, basePeriod, baseTf) {
  const cPeriod = clampInt(candidatePeriod, SL_LOOKBACK_PERIOD_MIN, SL_LOOKBACK_PERIOD_MAX, 5);
  const bPeriod = clampInt(basePeriod, SL_LOOKBACK_PERIOD_MIN, SL_LOOKBACK_PERIOD_MAX, 5);
  const cTf = SL_LOOKBACK_TF_SET.has(candidateTf) ? candidateTf : (SL_LOOKBACK_TF_SET.has(baseTf) ? baseTf : '5m');
  const bTf = SL_LOOKBACK_TF_SET.has(baseTf) ? baseTf : '5m';
  if (cPeriod === bPeriod && cTf === bTf) return 1.0;

  const candHorizon = effectiveLookbackBars(cPeriod) * (TIMEFRAME_MINUTES[cTf] || 5);
  const baseHorizon = effectiveLookbackBars(bPeriod) * (TIMEFRAME_MINUTES[bTf] || 5);
  const ratio = candHorizon / Math.max(0.25, baseHorizon);
  return round2(clamp(Math.pow(ratio, LOOKBACK_RANGE_EXPONENT), 0.35, 2.25));
}

export function formatLookbackLabel(period, timeframe) {
  const p = clampInt(period, SL_LOOKBACK_PERIOD_MIN, SL_LOOKBACK_PERIOD_MAX, 5);
  const tf = SL_LOOKBACK_TF_SET.has(timeframe) ? timeframe : '5m';
  return p === 0 ? `0b (curr) · ${tf}` : `${p}b · ${tf}`;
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

  const slDistPct = entryPrice > 0 && riskPerUnit > 0
    ? clamp((riskPerUnit / entryPrice) * 100, 0.01, 50)
    : -1;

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
    slDistPct,
    exitMs,
  };
}

/**
 * Extracts closed trades ONCE into contiguous TypedArrays for zero-GC O(N) What-If
 * and lookback simulations (<0.05ms per 1,000 trades).
 */
export function extractSlSampleVector(trades = [], fallbackTargetR = 2.0) {
  const safeTrades = Array.isArray(trades) ? trades : [];
  const rawLen = safeTrades.length;
  if (rawLen === 0) {
    return {
      count: 0,
      exitR: new Float64Array(0),
      maeR: new Float64Array(0),
      mfeR: new Float64Array(0),
      baseFeeR: new Float64Array(0),
      targetR: new Float64Array(0),
      durationMs: new Float64Array(0),
      timeToMaeMs: new Float64Array(0),
      timeToMfeMs: new Float64Array(0),
      slDistPct: new Float64Array(0),
      flags: new Uint8Array(0),
      chronoOrder: new Uint32Array(0),
      exactPathCount: 0,
      maeSum: 0,
      mfeSum: 0,
      winMaeSum: 0,
      winCount: 0,
      medianSlPct: null,
    };
  }

  const exitRBuf = new Float64Array(rawLen);
  const maeRBuf = new Float64Array(rawLen);
  const mfeRBuf = new Float64Array(rawLen);
  const baseFeeRBuf = new Float64Array(rawLen);
  const targetRBuf = new Float64Array(rawLen);
  const durationBuf = new Float64Array(rawLen);
  const timeToMaeBuf = new Float64Array(rawLen);
  const timeToMfeBuf = new Float64Array(rawLen);
  const slDistPctBuf = new Float64Array(rawLen);
  const exitMsBuf = new Float64Array(rawLen);
  const flagsBuf = new Uint8Array(rawLen);

  let count = 0;
  let exactPathCount = 0;
  let maeSum = 0;
  let mfeSum = 0;
  let winMaeSum = 0;
  let winCount = 0;
  const validSlPcts = [];
  let isAlreadyAsc = true;
  let isAlreadyDesc = true;
  let prevExitMs = -1;

  for (let i = 0; i < rawLen; i++) {
    const s = normalizeTradeSample(safeTrades[i], fallbackTargetR);
    if (!s) continue;

    exitRBuf[count] = s.exitR;
    maeRBuf[count] = s.maeR;
    mfeRBuf[count] = s.mfeR;
    baseFeeRBuf[count] = s.baseFeeR;
    targetRBuf[count] = s.targetR;
    durationBuf[count] = s.durationMs !== null ? s.durationMs : -1;
    timeToMaeBuf[count] = s.timeToMaeMs !== null ? s.timeToMaeMs : -1;
    timeToMfeBuf[count] = s.timeToMfeMs !== null ? s.timeToMfeMs : -1;
    slDistPctBuf[count] = s.slDistPct;
    exitMsBuf[count] = s.exitMs;

    let f = 0;
    if (s.isWin) {
      f |= FLAG_WIN;
      winMaeSum += s.maeR;
      winCount += 1;
    }
    if (s.isSlClosure) f |= FLAG_SL_CLOSURE;
    if (s.hasExactPath) {
      f |= FLAG_EXACT_PATH;
      exactPathCount += 1;
    }
    flagsBuf[count] = f;

    maeSum += s.maeR;
    mfeSum += s.mfeR;
    if (s.slDistPct > 0) validSlPcts.push(s.slDistPct);

    if (count > 0 && s.exitMs > 0 && prevExitMs > 0) {
      if (s.exitMs < prevExitMs) isAlreadyAsc = false;
      if (s.exitMs > prevExitMs) isAlreadyDesc = false;
    }
    if (s.exitMs > 0) prevExitMs = s.exitMs;
    count += 1;
  }

  const chronoOrder = new Uint32Array(count);
  if (isAlreadyAsc) {
    for (let i = 0; i < count; i++) chronoOrder[i] = i;
  } else if (isAlreadyDesc) {
    for (let i = 0; i < count; i++) chronoOrder[i] = count - 1 - i;
  } else {
    const indices = new Array(count);
    for (let i = 0; i < count; i++) indices[i] = i;
    indices.sort((a, b) => exitMsBuf[a] - exitMsBuf[b]);
    for (let i = 0; i < count; i++) chronoOrder[i] = indices[i];
  }

  return {
    count,
    exitR: exitRBuf.subarray(0, count),
    maeR: maeRBuf.subarray(0, count),
    mfeR: mfeRBuf.subarray(0, count),
    baseFeeR: baseFeeRBuf.subarray(0, count),
    targetR: targetRBuf.subarray(0, count),
    durationMs: durationBuf.subarray(0, count),
    timeToMaeMs: timeToMaeBuf.subarray(0, count),
    timeToMfeMs: timeToMfeBuf.subarray(0, count),
    slDistPct: slDistPctBuf.subarray(0, count),
    flags: flagsBuf.subarray(0, count),
    chronoOrder,
    exactPathCount,
    maeSum,
    mfeSum,
    winMaeSum,
    winCount,
    medianSlPct: validSlPcts.length > 0 ? round2(medianOf(validSlPcts)) : null,
  };
}

function summarizeScenarioFromVector(
  scale,
  vector,
  mode,
  baseline,
  includeCurves = false,
  maxCurvePoints = 80
) {
  const count = vector?.count || 0;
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
      deltaTotalR: 0,
      maxDrawdownR: 0,
      drawdownSavedR: 0,
      feeDragR: 0,
      clippedWinnersCount: 0,
      convertedWinnersCount: 0,
      estAvgDurationMs: null,
      isBaseline: scale === 1,
      ...(includeCurves ? { actualCurve: [0], simCurve: [0] } : {}),
    };
  }

  const {
    exitR,
    maeR,
    mfeR,
    baseFeeR,
    targetR,
    durationMs,
    timeToMaeMs,
    timeToMfeMs,
    flags,
    chronoOrder,
  } = vector;

  let wins = 0;
  let grossWinR = 0;
  let grossLossR = 0;
  let totalR = 0;
  let totalFeeDragR = 0;
  let clippedWinnersCount = 0;
  let convertedWinnersCount = 0;
  let durSum = 0;
  let durCount = 0;

  let cumR = 0;
  let peakR = 0;
  let maxDdR = 0;
  let actualCumR = 0;

  const stride = includeCurves && count > maxCurvePoints
    ? Math.ceil(count / Math.max(12, maxCurvePoints - 1))
    : 1;
  const actualCurve = includeCurves ? [0] : null;
  const simCurve = includeCurves ? [0] : null;

  const isExactBaseline = Math.abs(scale - 1) < 1e-6;
  const isTighter = !isExactBaseline && scale < 1;
  const isFixedExit = mode === 'fixed_exit';
  const invScale = 1 / scale;

  for (let pos = 0; pos < count; pos++) {
    const i = chronoOrder[pos];
    const sExitR = exitR[i];
    const sMaeR = maeR[i];
    const sMfeR = mfeR[i];
    const sBaseFeeR = baseFeeR[i];
    const sTargetR = targetR[i];
    const sDur = durationMs[i];
    const sTimeMae = timeToMaeMs[i];
    const sTimeMfe = timeToMfeMs[i];
    const sFlags = flags[i];
    const isWin = (sFlags & FLAG_WIN) !== 0;
    const isSlClosure = (sFlags & FLAG_SL_CLOSURE) !== 0;
    const hasExactPath = (sFlags & FLAG_EXACT_PATH) !== 0;

    const scaledFeeR = sBaseFeeR * invScale;
    const extraFeeR = scaledFeeR - sBaseFeeR;
    totalFeeDragR += scaledFeeR;

    let simR = sExitR;
    let estDur = sDur;

    if (isExactBaseline) {
      simR = sExitR;
    } else if (isTighter) {
      const clippedBySl = sMaeR >= scale;
      if (isFixedExit) {
        if (clippedBySl) {
          simR = -1.0 - extraFeeR;
          if (isWin) clippedWinnersCount += 1;
          if (sTimeMae >= 0) estDur = sTimeMae;
          else if (sDur >= 0) estDur = sDur * scale;
        } else {
          simR = sExitR * invScale - extraFeeR;
        }
      } else {
        const hitNewTp = sMfeR >= sTargetR * scale;
        if (hitNewTp && clippedBySl) {
          const mfeFirst = hasExactPath && sTimeMfe < sTimeMae;
          if (mfeFirst) {
            simR = sTargetR - extraFeeR;
            if (!isWin) convertedWinnersCount += 1;
            estDur = sTimeMfe;
          } else {
            simR = -1.0 - extraFeeR;
            if (isWin) clippedWinnersCount += 1;
            if (sTimeMae >= 0) estDur = sTimeMae;
            else if (sDur >= 0) estDur = sDur * scale;
          }
        } else if (hitNewTp) {
          simR = sTargetR - extraFeeR;
          if (!isWin) convertedWinnersCount += 1;
          if (sTimeMfe >= 0) estDur = sDur >= 0 ? Math.min(sDur, sTimeMfe) : sTimeMfe;
          else if (sDur >= 0) estDur = sDur * scale;
        } else if (clippedBySl) {
          simR = -1.0 - extraFeeR;
          if (isWin) clippedWinnersCount += 1;
          if (sTimeMae >= 0) estDur = sTimeMae;
          else if (sDur >= 0) estDur = sDur * scale;
        } else {
          simR = sExitR * invScale - extraFeeR;
        }
      }
    } else {
      if (isSlClosure) {
        simR = -Math.max(Math.abs(sExitR), 1.0) * invScale - extraFeeR;
      } else {
        simR = sExitR * invScale - extraFeeR;
      }
    }

    totalR += simR;
    cumR += simR;
    if (cumR > peakR) peakR = cumR;
    const dd = peakR - cumR;
    if (dd > maxDdR) maxDdR = dd;

    if (includeCurves) {
      actualCumR += sExitR;
      if ((pos + 1) % stride === 0 || pos === count - 1) {
        actualCurve.push(round2(actualCumR));
        simCurve.push(round2(cumR));
      }
    }

    if (simR > 0) {
      wins += 1;
      grossWinR += simR;
    } else if (simR < 0) {
      grossLossR += Math.abs(simR);
    }

    if (estDur >= 0) {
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
  const baseTotalR = baseline ? baseline.totalR : totalR;
  const baseDdR = baseline ? baseline.maxDrawdownR : maxDdR;

  const deltaPfPct = basePf > 0
    ? ((profitFactor - basePf) / basePf) * 100
    : (profitFactor > 0 ? 100 : 0);

  return {
    scale,
    label: isExactBaseline ? '1.0× (Current)' : `${scale}× SL`,
    winRate: round2(winRate),
    deltaWinRate: round2(winRate - baseWr),
    profitFactor: round2(Math.min(profitFactor, 99.99)),
    deltaPfPct: round2(deltaPfPct),
    avgR: round3(avgR),
    deltaAvgR: round3(avgR - baseAvgR),
    totalR: round2(totalR),
    deltaTotalR: round2(totalR - baseTotalR),
    maxDrawdownR: round2(maxDdR),
    drawdownSavedR: round2(baseDdR - maxDdR),
    feeDragR: round3(feeDragR),
    clippedWinnersCount,
    convertedWinnersCount,
    estAvgDurationMs: durCount > 0 ? Math.round(durSum / durCount) : null,
    isBaseline: isExactBaseline,
    ...(includeCurves ? { actualCurve, simCurve } : {}),
  };
}

function buildDurationBucketsFromVector(vector) {
  const count = vector?.count || 0;
  const validDurations = [];
  const winDurations = [];
  const lossDurations = [];
  let timeToMfeSum = 0;
  let timeToMfeCount = 0;
  let timeToMaeSum = 0;
  let timeToMaeCount = 0;

  for (let i = 0; i < count; i++) {
    const dur = vector.durationMs[i];
    const exR = vector.exitR[i];
    const isWin = (vector.flags[i] & FLAG_WIN) !== 0;
    if (dur >= 0) {
      validDurations.push(dur);
      if (isWin) winDurations.push(dur);
      else if (exR < 0) lossDurations.push(dur);
    }
    const tMfe = vector.timeToMfeMs[i];
    if (tMfe >= 0) {
      timeToMfeSum += tMfe;
      timeToMfeCount += 1;
    }
    const tMae = vector.timeToMaeMs[i];
    if (tMae >= 0) {
      timeToMaeSum += tMae;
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

  for (let i = 0; i < count; i++) {
    const dur = vector.durationMs[i];
    if (dur < 0) continue;
    const exR = vector.exitR[i];
    const mR = vector.maeR[i];
    for (let b = 0; b < acc.length; b++) {
      if (dur >= acc[b].min && dur < acc[b].max) {
        const bucket = acc[b];
        bucket.count += 1;
        bucket.totalR += exR;
        bucket.maeSum += mR;
        if (exR > 0) {
          bucket.wins += 1;
          bucket.grossWinR += exR;
        } else if (exR < 0) {
          bucket.grossLossR += Math.abs(exR);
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
 * Computes a strictly bounded, allowlisted SL Lookback adjustment plan
 * updating `sl_lookback_period`, `sl_lookback_timeframe`, and optionally switching `sl_type`
 * to `'lookback_low/high'` when migrating from a non-lookback SL mode.
 */
export function computeSlLookbackAdjustmentPlan(strategyCfg = {}, options = {}) {
  const currentType = String(strategyCfg?.sl_type || 'pct');
  const isCurrentlyLookback = currentType === 'lookback_low/high';
  const currentTf = resolveLookbackTimeframe(strategyCfg);
  const currentPeriod = clampInt(
    strategyCfg?.sl_lookback_period,
    SL_LOOKBACK_PERIOD_MIN,
    SL_LOOKBACK_PERIOD_MAX,
    5
  );

  const rawPeriodNum = Number(options?.period);
  const nextPeriod = clampInt(
    options?.period,
    SL_LOOKBACK_PERIOD_MIN,
    SL_LOOKBACK_PERIOD_MAX,
    currentPeriod
  );
  const clamped =
    options?.period != null &&
    options?.period !== '' &&
    Number.isFinite(rawPeriodNum) &&
    (Math.round(rawPeriodNum) < SL_LOOKBACK_PERIOD_MIN ||
      Math.round(rawPeriodNum) > SL_LOOKBACK_PERIOD_MAX);

  const hasExplicitTf = options?.timeframe != null && String(options.timeframe).trim() !== '';
  const rawNextTf = hasExplicitTf ? String(options.timeframe).trim() : currentTf;
  if (hasExplicitTf && !SL_LOOKBACK_TF_SET.has(rawNextTf)) {
    return {
      supported: false,
      kind: 'lookback',
      hasChange: false,
      scale: 1,
      slType: currentType,
      period: currentPeriod,
      timeframe: currentTf,
      currentPeriod,
      currentTimeframe: currentTf,
      switchedFromType: null,
      updates: {},
      changes: [],
      shortBadge: `Invalid TF (${rawNextTf})`,
      summary: `Unsupported SL lookback timeframe "${rawNextTf}"`,
      clamped: false,
    };
  }
  const nextTf = SL_LOOKBACK_TF_SET.has(rawNextTf) ? rawNextTf : currentTf;
  const switchToLookback = Boolean(options?.switchToLookback || !isCurrentlyLookback);

  const effectiveScale = Number.isFinite(Number(options?.effectiveScale))
    ? round2(clamp(Number(options.effectiveScale), 0.35, 2.25))
    : estimateLookbackScale(nextPeriod, nextTf, currentPeriod, currentTf);

  const updates = {};
  const changes = [];

  if (!isCurrentlyLookback && switchToLookback) {
    updates.sl_type = 'lookback_low/high';
    changes.push({
      field: 'sl_type',
      label: 'SL Type',
      before: currentType,
      after: 'lookback_low/high',
      beforeText: currentType.toUpperCase(),
      afterText: 'LOOKBACK',
    });
  }

  if (nextPeriod !== currentPeriod || (!isCurrentlyLookback && switchToLookback)) {
    updates.sl_lookback_period = nextPeriod;
    changes.push({
      field: 'sl_lookback_period',
      label: 'SL Lookback Bars',
      before: currentPeriod,
      after: nextPeriod,
      beforeText: `${currentPeriod}`,
      afterText: `${nextPeriod}`,
    });
  }

  if (nextTf !== currentTf || (!isCurrentlyLookback && switchToLookback)) {
    updates.sl_lookback_timeframe = nextTf;
    changes.push({
      field: 'sl_lookback_timeframe',
      label: 'SL Lookback TF',
      before: currentTf,
      after: nextTf,
      beforeText: currentTf,
      afterText: nextTf,
    });
  }

  const hasChange = changes.length > 0;
  const shortBadge = `SL Lookback ${nextPeriod}b·${nextTf}`;
  const summary = !hasChange
    ? `Lookback unchanged (${currentPeriod}b · ${currentTf})`
    : !isCurrentlyLookback && switchToLookback
      ? `Switch to Lookback ${nextPeriod}b · ${nextTf}`
      : nextTf !== currentTf
        ? `Lookback ${currentPeriod}b·${currentTf} → ${nextPeriod}b·${nextTf}`
        : `Lookback ${currentPeriod} → ${nextPeriod} bars (${nextTf})`;

  return {
    supported: true,
    kind: 'lookback',
    hasChange,
    scale: effectiveScale,
    slType: 'lookback_low/high',
    period: nextPeriod,
    timeframe: nextTf,
    currentPeriod,
    currentTimeframe: currentTf,
    switchedFromType: !isCurrentlyLookback && switchToLookback ? currentType : null,
    updates,
    changes,
    shortBadge,
    summary,
    clamped,
  };
}

/**
 * Safely applies only allowlisted SL numeric/enum updates from an SL adjustment plan onto a config clone.
 */
export function applySlAdjustmentToConfig(cfg = {}, slAdjustment = null) {
  const base = cfg && typeof cfg === 'object' ? { ...cfg } : {};
  if (!slAdjustment || !slAdjustment.updates || typeof slAdjustment.updates !== 'object') {
    return base;
  }

  const ALLOWED_PCT_FIELDS = ['sl_distance_pct', 'sl_min_pct', 'sl_max_pct', 'trailing_stop_distance_pct'];
  for (let i = 0; i < ALLOWED_PCT_FIELDS.length; i++) {
    const key = ALLOWED_PCT_FIELDS[i];
    if (Object.prototype.hasOwnProperty.call(slAdjustment.updates, key)) {
      const val = Number(slAdjustment.updates[key]);
      if (Number.isFinite(val)) {
        base[key] = clamp(round2(val), SL_MIN_PCT, SL_MAX_PCT);
      }
    }
  }
  if (Object.prototype.hasOwnProperty.call(slAdjustment.updates, 'sl_type')) {
    const rawType = String(slAdjustment.updates.sl_type || '').trim();
    if (rawType === 'lookback_low/high' || rawType === 'pct') {
      base.sl_type = rawType;
    }
  }
  if (Object.prototype.hasOwnProperty.call(slAdjustment.updates, 'sl_lookback_period')) {
    const rawPeriod = Number(slAdjustment.updates.sl_lookback_period);
    if (Number.isFinite(rawPeriod)) {
      base.sl_lookback_period = clampInt(rawPeriod, SL_LOOKBACK_PERIOD_MIN, SL_LOOKBACK_PERIOD_MAX, 5);
    }
  }
  if (Object.prototype.hasOwnProperty.call(slAdjustment.updates, 'sl_lookback_timeframe')) {
    const rawTf = String(slAdjustment.updates.sl_lookback_timeframe || '').trim();
    if (SL_LOOKBACK_TF_SET.has(rawTf)) {
      base.sl_lookback_timeframe = rawTf;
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
 * Generates a compact, deduplicated set of SL lookback candidates around the strategy's
 * baseline timeframe and period, evaluated in a single low-allocation loop over `vector`.
 */
function buildLookbackCandidates(baseLookback) {
  const { period: baseP, timeframe: baseTf } = baseLookback;
  const seen = new Set();
  const list = [];

  const add = (p, tf, tag = null) => {
    const cleanP = clampInt(p, SL_LOOKBACK_PERIOD_MIN, SL_LOOKBACK_PERIOD_MAX, 5);
    const cleanTf = SL_LOOKBACK_TF_SET.has(tf) ? tf : baseTf;
    const key = `${cleanP}:${cleanTf}`;
    if (seen.has(key)) return;
    seen.add(key);
    const effectiveScale = estimateLookbackScale(cleanP, cleanTf, baseP, baseTf);
    list.push({
      id: key,
      period: cleanP,
      timeframe: cleanTf,
      label: formatLookbackLabel(cleanP, cleanTf),
      effectiveScale,
      isCurrent: cleanP === baseP && cleanTf === baseTf,
      tag,
    });
  };

  // Same-timeframe period ladder (tighter -> baseline -> wider)
  const tight1 = baseP <= 2 ? 0 : Math.max(1, Math.floor(baseP * 0.25));
  const tight2 = baseP <= 2 ? Math.max(1, baseP - 1) : Math.max(1, Math.round(baseP * 0.5));
  const tight3 = baseP >= 5 ? Math.max(2, Math.round(baseP * 0.75)) : null;
  const wide1 = Math.min(SL_LOOKBACK_PERIOD_MAX, Math.max(baseP + 2, Math.round(baseP * 1.6)));
  const wide2 = Math.min(SL_LOOKBACK_PERIOD_MAX, Math.max(baseP + 5, Math.round(baseP * 2.5)));

  add(tight1, baseTf, 'Tight');
  add(tight2, baseTf, 'Tighter');
  if (tight3 !== null) add(tight3, baseTf, 'Trim');
  add(baseP, baseTf, 'Baseline');
  add(wide1, baseTf, 'Wider');
  add(wide2, baseTf, 'Broad');

  // Adjacent timeframe structural alternatives (1 step faster / 1 step slower in UI TF ladder)
  const uiIdx = SL_LOOKBACK_UI_TIMEFRAMES.indexOf(baseTf);
  if (uiIdx > 0) {
    const fasterTf = SL_LOOKBACK_UI_TIMEFRAMES[uiIdx - 1];
    add(Math.max(2, Math.min(8, Math.round(baseP * 0.75))), fasterTf, 'Faster TF');
  }
  if (uiIdx >= 0 && uiIdx < SL_LOOKBACK_UI_TIMEFRAMES.length - 1) {
    const slowerTf = SL_LOOKBACK_UI_TIMEFRAMES[uiIdx + 1];
    add(Math.max(1, Math.min(3, Math.round(baseP * 0.4))), slowerTf, 'HTF');
  }

  list.sort((a, b) => a.effectiveScale - b.effectiveScale || a.period - b.period);
  return list.slice(0, 8);
}

/**
 * Evaluates SL Lookback candidates & builds an actionable Lookback Recommendation
 * directly from a pre-extracted TypedArray `vector`.
 */
export function analyzeSlLookbacksFromVector(
  vector,
  baselineScenario,
  strategyConfig = {},
  options = {}
) {
  const mode = options.mode === 'fixed_exit' ? 'fixed_exit' : 'scaled_tp';
  const medianDurationMs = options.medianDurationMs ?? null;
  const confidence = options.confidence || 'moderate';
  const baseLookback = resolveBaselineLookback(strategyConfig, medianDurationMs);
  const rawCandidates = buildLookbackCandidates(baseLookback);
  const totalEvaluated = vector?.count || 0;
  const baseSlPct = vector?.medianSlPct ?? (
    Number(strategyConfig?.sl_distance_pct) > 0 ? round2(Number(strategyConfig.sl_distance_pct)) : null
  );

  const candidates = rawCandidates.map((cand) => {
    const sim = cand.isCurrent
      ? baselineScenario
      : summarizeScenarioFromVector(cand.effectiveScale, vector, mode, baselineScenario, false);
    const estSlDistPct = baseSlPct !== null ? round2(clamp(baseSlPct * cand.effectiveScale, SL_MIN_PCT, 50)) : null;
    return {
      ...cand,
      ...sim,
      estSlDistPct,
    };
  });

  // Always evaluate recommendation consistently under scaled_tp
  const evalCandidates = mode === 'scaled_tp'
    ? candidates
    : rawCandidates.map((cand) => {
        const sim = cand.isCurrent
          ? baselineScenario
          : summarizeScenarioFromVector(cand.effectiveScale, vector, 'scaled_tp', baselineScenario, false);
        const estSlDistPct = baseSlPct !== null ? round2(clamp(baseSlPct * cand.effectiveScale, SL_MIN_PCT, 50)) : null;
        return { ...cand, ...sim, estSlDistPct };
      });

  let bestFavorable = null;
  let bestTested = null;

  for (let i = 0; i < evalCandidates.length; i++) {
    const cand = evalCandidates[i];
    if (cand.isCurrent) continue;

    if (
      !bestTested ||
      cand.avgR > bestTested.avgR ||
      (Math.abs(cand.avgR - bestTested.avgR) < 0.01 && cand.profitFactor > bestTested.profitFactor)
    ) {
      bestTested = cand;
    }

    if (cand.effectiveScale >= 1.0) continue; // Only auto-recommend tighter lookbacks where excursion path is observable
    const pfImproves =
      cand.profitFactor >= 1.15 &&
      (cand.profitFactor >= baselineScenario.profitFactor * 1.1 ||
        (baselineScenario.profitFactor < 1.0 && cand.profitFactor >= 1.15));
    const avgRImproves = cand.avgR > baselineScenario.avgR + 0.05;
    const wrStable = cand.winRate >= baselineScenario.winRate - 5;
    const feeAcceptable = cand.feeDragR <= 0.35;

    if (totalEvaluated >= MIN_FAVORABLE_SAMPLE && pfImproves && avgRImproves && wrStable && feeAcceptable) {
      if (
        !bestFavorable ||
        cand.avgR > bestFavorable.avgR ||
        (Math.abs(cand.avgR - bestFavorable.avgR) < 0.01 && cand.profitFactor > bestFavorable.profitFactor)
      ) {
        bestFavorable = cand;
      }
    }
  }

  let recommendation;
  if (totalEvaluated < MIN_FAVORABLE_SAMPLE) {
    recommendation = {
      favorable: false,
      confidence: 'low',
      recommendedPeriod: null,
      recommendedTimeframe: null,
      effectiveScale: null,
      headline: `Need ${MIN_FAVORABLE_SAMPLE}+ closed trades for SL lookback tuning`,
      detail: `Baseline ${formatLookbackLabel(baseLookback.period, baseLookback.timeframe)} — gather ${MIN_FAVORABLE_SAMPLE - totalEvaluated} more closed trades before changing lookback bars.`,
      bestCandidate: null,
      bestTestedCandidate: bestTested,
      slPlan: null,
      canApplyToConfig: false,
    };
  } else if (bestFavorable) {
    const slPlan = computeSlLookbackAdjustmentPlan(strategyConfig, {
      period: bestFavorable.period,
      timeframe: bestFavorable.timeframe,
      switchToLookback: !baseLookback.isLookbackSl,
      effectiveScale: bestFavorable.effectiveScale,
    });
    recommendation = {
      favorable: true,
      confidence,
      recommendedPeriod: bestFavorable.period,
      recommendedTimeframe: bestFavorable.timeframe,
      effectiveScale: bestFavorable.effectiveScale,
      headline: baseLookback.isLookbackSl
        ? `Tighten SL Lookback to ${bestFavorable.label} (~${bestFavorable.effectiveScale}× width)`
        : `Try Structural Lookback SL: ${bestFavorable.label} (~${bestFavorable.effectiveScale}× width)`,
      detail: `Simulated PF ${baselineScenario.profitFactor.toFixed(2)} → ${bestFavorable.profitFactor.toFixed(2)} (${bestFavorable.deltaPfPct >= 0 ? '+' : ''}${bestFavorable.deltaPfPct.toFixed(0)}%), WR ${bestFavorable.deltaWinRate >= 0 ? '+' : ''}${bestFavorable.deltaWinRate.toFixed(1)}%, Avg R ${bestFavorable.deltaAvgR >= 0 ? '+' : ''}${bestFavorable.deltaAvgR.toFixed(2)}R after ${bestFavorable.feeDragR.toFixed(2)}R fee drag.`,
      bestCandidate: bestFavorable,
      bestTestedCandidate: bestFavorable,
      slPlan,
      canApplyToConfig: Boolean(slPlan?.supported && slPlan?.hasChange),
    };
  } else {
    recommendation = {
      favorable: false,
      confidence,
      recommendedPeriod: null,
      recommendedTimeframe: null,
      effectiveScale: null,
      headline: baseLookback.isLookbackSl
        ? `Keep current ${formatLookbackLabel(baseLookback.period, baseLookback.timeframe)} lookback`
        : `Current SL outperforms tighter lookbacks (anchor ${formatLookbackLabel(baseLookback.period, baseLookback.timeframe)})`,
      detail: 'Tighter lookback windows clip too many early winners or raise fee drag without a ≥10% PF gain. Test custom bars/TF in What-If below.',
      bestCandidate: null,
      bestTestedCandidate: bestTested,
      slPlan: null,
      canApplyToConfig: false,
    };
  }

  return {
    baseLookback,
    baseSlPct,
    candidates,
    recommendation,
  };
}

/**
 * Ultra-fast What-If & Side-by-Side Comparison simulator over a pre-extracted TypedArray `vector`.
 * Supports both SL Lookback (bars + timeframe) and direct SL Scale adjustments with zero trade re-parsing.
 */
export function simulateSlWhatIfFromVector(
  vector,
  strategyConfig = {},
  params = {}
) {
  const mode = params.mode === 'fixed_exit' ? 'fixed_exit' : 'scaled_tp';
  const kind = params.kind === 'scale' ? 'scale' : 'lookback';
  const maxCurvePoints = clampInt(params.maxCurvePoints, 20, 160, 80);
  const medianDurationMs = params.medianDurationMs ?? null;

  const baseLookback = resolveBaselineLookback(strategyConfig, medianDurationMs);
  const baseSlPct = vector?.medianSlPct ?? (
    Number(strategyConfig?.sl_distance_pct) > 0 ? round2(Number(strategyConfig.sl_distance_pct)) : null
  );

  const baseline = summarizeScenarioFromVector(1.0, vector, mode, null, false);

  let effectiveScale = 1.0;
  let candidateConfigLabel = '';
  let plan = null;
  let period = baseLookback.period;
  let timeframe = baseLookback.timeframe;

  if (kind === 'lookback') {
    period = clampInt(params.period, SL_LOOKBACK_PERIOD_MIN, SL_LOOKBACK_PERIOD_MAX, baseLookback.period);
    timeframe = SL_LOOKBACK_TF_SET.has(params.timeframe) ? params.timeframe : baseLookback.timeframe;
    const baseDerivedScale = estimateLookbackScale(period, timeframe, baseLookback.period, baseLookback.timeframe);
    const fineTuneMult = Number.isFinite(Number(params.fineTuneMult))
      ? clamp(Number(params.fineTuneMult), 0.7, 1.4)
      : 1.0;
    effectiveScale = round2(clamp(baseDerivedScale * fineTuneMult, 0.35, 2.25));
    candidateConfigLabel = formatLookbackLabel(period, timeframe);
    plan = computeSlLookbackAdjustmentPlan(strategyConfig, {
      period,
      timeframe,
      switchToLookback: Boolean(params.switchToLookback ?? !baseLookback.isLookbackSl),
      effectiveScale,
    });
  } else {
    effectiveScale = round2(clamp(Number(params.scale) || 1.0, 0.35, 2.25));
    candidateConfigLabel = `${effectiveScale.toFixed(2)}× SL`;
    plan = computeSlAdjustmentPlan(strategyConfig, effectiveScale);
  }

  const candidate = summarizeScenarioFromVector(
    effectiveScale,
    vector,
    mode,
    baseline,
    true,
    maxCurvePoints
  );

  const currentConfigLabel = baseLookback.isLookbackSl
    ? formatLookbackLabel(baseLookback.period, baseLookback.timeframe)
    : baseSlPct !== null
      ? `${String(strategyConfig?.sl_type || 'pct').toUpperCase()} · ${baseSlPct}%`
      : String(strategyConfig?.sl_type || 'pct').toUpperCase();

  const candidateEstSlPct = baseSlPct !== null
    ? round2(clamp(baseSlPct * effectiveScale, SL_MIN_PCT, 50))
    : null;

  const deltaPf = round2(candidate.profitFactor - baseline.profitFactor);
  const deltaFeeDragR = round3(candidate.feeDragR - baseline.feeDragR);
  const estDurationDeltaMs =
    candidate.estAvgDurationMs !== null && baseline.estAvgDurationMs !== null
      ? candidate.estAvgDurationMs - baseline.estAvgDurationMs
      : null;

  const isNoChange = Math.abs(effectiveScale - 1) < 0.01 && !plan?.hasChange;
  let verdict;
  if ((vector?.count || 0) === 0) {
    verdict = { tone: 'neutral', label: 'No closed trades', detail: 'Close trades to run What-If comparison.' };
  } else if (isNoChange) {
    verdict = { tone: 'neutral', label: 'Matches Current Baseline', detail: 'Adjust lookback bars, timeframe, or SL width to compare outcomes.' };
  } else if (
    effectiveScale < 1 &&
    candidate.profitFactor >= baseline.profitFactor * 1.08 &&
    candidate.avgR > baseline.avgR + 0.03 &&
    candidate.feeDragR <= 0.35
  ) {
    verdict = {
      tone: 'green',
      label: `Improves Edge (+${candidate.deltaPfPct.toFixed(0)}% PF · ${candidate.deltaAvgR >= 0 ? '+' : ''}${candidate.deltaAvgR.toFixed(2)}R/t)`,
      detail: `Net total R moves ${baseline.totalR.toFixed(1)}R → ${candidate.totalR.toFixed(1)}R with ${candidate.drawdownSavedR >= 0 ? `${candidate.drawdownSavedR.toFixed(1)}R lower` : `${Math.abs(candidate.drawdownSavedR).toFixed(1)}R higher`} peak drawdown.`,
    };
  } else if (effectiveScale > 1) {
    verdict = {
      tone: 'neutral',
      label: `Wider SL (${effectiveScale.toFixed(2)}× · Conservative Bound)`,
      detail: `Post-SL reversals on previously stopped trades cannot be invented without tick replay; lower notional trims fee drag to ${candidate.feeDragR.toFixed(2)}R/trade.`,
    };
  } else if (candidate.avgR < baseline.avgR - 0.02 || candidate.profitFactor < baseline.profitFactor) {
    verdict = {
      tone: 'amber',
      label: `Degrades Edge (${candidate.deltaPfPct.toFixed(0)}% PF · ${candidate.deltaAvgR.toFixed(2)}R/t)`,
      detail: candidate.clippedWinnersCount > 0
        ? `Clips ${candidate.clippedWinnersCount} winner${candidate.clippedWinnersCount === 1 ? '' : 's'} on early drawdown and lifts fee drag to ${candidate.feeDragR.toFixed(2)}R.`
        : `Fee drag (${candidate.feeDragR.toFixed(2)}R) outweighs tighter target gains.`,
    };
  } else {
    verdict = {
      tone: 'neutral',
      label: `Marginal Shift (${candidate.deltaPfPct >= 0 ? '+' : ''}${candidate.deltaPfPct.toFixed(0)}% PF)`,
      detail: 'Modest change vs. current baseline — verify across more trades before switching.',
    };
  }

  return {
    kind,
    mode,
    tradesCount: vector?.count || 0,
    effectiveScale,
    period,
    timeframe,
    baseLookback,
    baseline: {
      ...baseline,
      configLabel: currentConfigLabel,
      estSlDistPct: baseSlPct,
    },
    candidate: {
      ...candidate,
      configLabel: candidateConfigLabel,
      estSlDistPct: candidateEstSlPct,
    },
    deltas: {
      winRate: candidate.deltaWinRate,
      pf: deltaPf,
      pfPct: candidate.deltaPfPct,
      avgR: candidate.deltaAvgR,
      totalR: candidate.deltaTotalR,
      drawdownSavedR: candidate.drawdownSavedR,
      feeDragR: deltaFeeDragR,
      estDurationDeltaMs,
    },
    curves: {
      actual: candidate.actualCurve || [0],
      simulated: candidate.simCurve || [0],
    },
    verdict,
    plan,
  };
}

/**
 * Single-pass O(N) Stop-Loss Sensitivity, Lookback Recommender & Duration-vs-Profit-Factor analyzer.
 *
 * Uses pre-extracted TypedArray trade vectors for minimal memory pressure and sub-millisecond evaluation.
 * Accepts an optional pre-extracted `options.vector` so interactive callers never re-parse trades.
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

  const vector = options.vector && typeof options.vector.count === 'number'
    ? options.vector
    : extractSlSampleVector(trades, fallbackTargetR);

  const totalEvaluated = vector.count;
  const baselineScenario = summarizeScenarioFromVector(1.0, vector, mode, null, false);
  const scenarios = scales.map((scale) =>
    scale === 1.0
      ? baselineScenario
      : summarizeScenarioFromVector(scale, vector, mode, baselineScenario, false)
  );

  // Also compute scaled_tp recommendation consistently regardless of current UI display mode
  const evalScenarios = mode === 'scaled_tp'
    ? scenarios
    : [0.5, 0.65, 0.75].map((k) => summarizeScenarioFromVector(k, vector, 'scaled_tp', baselineScenario, false));

  const durationAnalysis = buildDurationBucketsFromVector(vector);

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

  const pathCoveragePct = totalEvaluated > 0 ? Math.round((vector.exactPathCount / totalEvaluated) * 100) : 0;
  const confidence = totalEvaluated < MIN_FAVORABLE_SAMPLE
    ? 'low'
    : pathCoveragePct >= 60 && totalEvaluated >= 20
      ? 'high'
      : 'moderate';

  const lookbackAnalysis = analyzeSlLookbacksFromVector(
    vector,
    baselineScenario,
    strategyConfig,
    {
      mode,
      medianDurationMs: durationAnalysis.medianDurationMs,
      confidence,
    }
  );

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
      lookbackRecommendation: lookbackAnalysis.recommendation,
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
      lookbackRecommendation: lookbackAnalysis.recommendation,
    };
  } else {
    const halfScenario = evalScenarios.find((s) => s.scale === 0.5) || tighteningCandidates[0];
    const clipPct = vector.winCount > 0 && halfScenario
      ? Math.round((halfScenario.clippedWinnersCount / vector.winCount) * 100)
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
      lookbackRecommendation: lookbackAnalysis.recommendation,
    };
  }

  return {
    mode,
    vector,
    baseline: {
      tradesCount: totalEvaluated,
      winRate: baselineScenario.winRate,
      profitFactor: baselineScenario.profitFactor,
      avgR: baselineScenario.avgR,
      totalR: baselineScenario.totalR,
      maxDrawdownR: baselineScenario.maxDrawdownR,
      feeDragR: baselineScenario.feeDragR,
      avgMaeR: totalEvaluated > 0 ? round2(vector.maeSum / totalEvaluated) : 0,
      avgMfeR: totalEvaluated > 0 ? round2(vector.mfeSum / totalEvaluated) : 0,
      avgWinnerMaeR: vector.winCount > 0 ? round2(vector.winMaeSum / vector.winCount) : 0,
      medianSlPct: vector.medianSlPct,
      exactPathCount: vector.exactPathCount,
      pathCoveragePct,
      avgDurationMs: durationAnalysis.avgDurationMs,
      medianDurationMs: durationAnalysis.medianDurationMs,
      medianWinDurationMs: durationAnalysis.medianWinDurationMs,
      medianLossDurationMs: durationAnalysis.medianLossDurationMs,
      avgTimeToMfeMs: durationAnalysis.avgTimeToMfeMs,
      avgTimeToMaeMs: durationAnalysis.avgTimeToMaeMs,
    },
    scenarios,
    lookbackAnalysis,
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

