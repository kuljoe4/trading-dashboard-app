/**
 * High-performance O(N) Adaptive Risk Sizing & Rolling Metric Replay Engine.
 *
 * Performance Architecture:
 * - Stage 1 (`extractTradeVectors`): Runs ONLY when the `trades` array changes.
 *   Normalizes trade objects once into compact Float64Array vectors (chronological order).
 * - Stage 2 (`runAdaptiveReplay`): Runs on slider/mode changes in a single fused O(N) pass
 *   using O(1) sliding-window ring sums (zero per-step array slicing or object allocations).
 * - Single-Pass Extreme-Preserving Downsampling: Compresses arbitrary history lengths
 *   strictly to `<= maxBuckets` (default 160) buckets while preserving bucket highs, lows,
 *   peak exposure, and hard-reset events.
 *
 * Parity: Matches `backend/node/src/engine/adaptive-risk.util.ts` across all 7 modes:
 *   fixed | auto_edge | martingale | anti_martingale | cold_throttle | regime_scaler | fractional_kelly
 */

export const ADAPTIVE_RISK_MODES = [
  'fixed',
  'auto_edge',
  'martingale',
  'anti_martingale',
  'cold_throttle',
  'regime_scaler',
  'fractional_kelly',
];

export const DEFAULT_ADAPTIVE_CONFIG = {
  risk_pct_per_trade: 1.0,
  max_total_risk_pct: 5.0,
  risk_scaling_mode: 'fixed',
  adaptive_scale_max_total_risk: true,
  martingale_enabled: false,
  martingale_multiplier: 2.0,
  martingale_max_steps: 3,
  martingale_reset_threshold_pct: 4.0,
  martingale_post_reset_behavior: 'wait',
  anti_martingale_multiplier: 1.35,
  anti_martingale_max_steps: 3,
  anti_martingale_max_risk_pct: 4.0,
  cold_throttle_step_factor: 0.75,
  cold_throttle_min_multiplier: 0.35,
  cold_throttle_recovery_wins: 2,
  regime_window_trades: 20,
  regime_pf_boost_threshold: 1.6,
  regime_pf_cut_threshold: 1.0,
  regime_wr_boost_pct: 50,
  regime_boost_multiplier: 1.35,
  regime_throttle_multiplier: 0.4,
  regime_max_risk_pct: 4.0,
  kelly_fraction: 0.25,
  kelly_window_trades: 30,
  kelly_min_risk_pct: 0.25,
  kelly_max_risk_pct: 4.0,
};

function clamp(n, lo, hi) {
  return n < lo ? lo : n > hi ? hi : n;
}

function round4(n) {
  return Math.round(n * 10000) / 10000;
}

export function computeEffectiveMaxTotalRiskPct(
  baseMaxTotalRiskPct,
  baseRiskPct,
  activeMultiplier,
  mode,
  scaleEnabled = true,
) {
  const baseMax = clamp(Number(baseMaxTotalRiskPct) || 5.0, 0.1, 100.0);
  if (mode === 'fixed' || scaleEnabled === false) {
    return round4(baseMax);
  }
  const effectiveRiskPct = Math.max(0.05, Number(baseRiskPct) || 1.0) * Math.max(0.01, Number(activeMultiplier) || 1.0);
  return round4(clamp(Math.max(effectiveRiskPct, baseMax * activeMultiplier), 0.1, 100.0));
}

export function resolveRiskScalingMode(cfg) {
  const raw = cfg?.risk_scaling_mode;
  if (raw && ADAPTIVE_RISK_MODES.includes(raw)) {
    return raw;
  }
  if (cfg?.martingale_enabled === true) {
    return 'martingale';
  }
  return 'fixed';
}

export function normalizeAdaptiveConfig(rawCfg = {}) {
  const mode = resolveRiskScalingMode(rawCfg);
  const baseRisk = Math.max(0.05, Number(rawCfg?.risk_pct_per_trade) || 1.0);
  const baseMaxTotal = clamp(Number(rawCfg?.max_total_risk_pct) || 5.0, 0.1, 100.0);
  const rawKellyMin = clamp(Number(rawCfg?.kelly_min_risk_pct) || 0.25, 0.05, 5.0);
  const rawKellyMax = clamp(Number(rawCfg?.kelly_max_risk_pct) || 4.0, 0.5, 20.0);
  return {
    risk_pct_per_trade: baseRisk,
    max_total_risk_pct: baseMaxTotal,
    risk_scaling_mode: mode,
    adaptive_scale_max_total_risk: rawCfg?.adaptive_scale_max_total_risk !== false,
    martingale_enabled: mode === 'martingale',
    martingale_multiplier: clamp(Number(rawCfg?.martingale_multiplier) || 2.0, 1.0, 10.0),
    martingale_max_steps: Math.round(clamp(Number(rawCfg?.martingale_max_steps) || 3, 1, 20)),
    martingale_reset_threshold_pct: clamp(Number(rawCfg?.martingale_reset_threshold_pct) || 4.0, 0.1, 100.0),
    martingale_post_reset_behavior: rawCfg?.martingale_post_reset_behavior === 'restart' ? 'restart' : 'wait',
    anti_martingale_multiplier: clamp(Number(rawCfg?.anti_martingale_multiplier) || 1.35, 1.05, 3.0),
    anti_martingale_max_steps: Math.round(clamp(Number(rawCfg?.anti_martingale_max_steps) || 3, 1, 10)),
    anti_martingale_max_risk_pct: clamp(Number(rawCfg?.anti_martingale_max_risk_pct) || 4.0, 0.1, 20.0),
    cold_throttle_step_factor: clamp(Number(rawCfg?.cold_throttle_step_factor) || 0.75, 0.3, 0.95),
    cold_throttle_min_multiplier: clamp(Number(rawCfg?.cold_throttle_min_multiplier) || 0.35, 0.1, 0.95),
    cold_throttle_recovery_wins: Math.round(clamp(Number(rawCfg?.cold_throttle_recovery_wins) || 2, 1, 5)),
    regime_window_trades: Math.round(clamp(Number(rawCfg?.regime_window_trades) || 20, 5, 100)),
    regime_pf_boost_threshold: clamp(Number(rawCfg?.regime_pf_boost_threshold) || 1.6, 1.0, 5.0),
    regime_pf_cut_threshold: clamp(Number(rawCfg?.regime_pf_cut_threshold) || 1.0, 0.2, 2.0),
    regime_wr_boost_pct: clamp(Number(rawCfg?.regime_wr_boost_pct) || 50, 20, 85),
    regime_boost_multiplier: clamp(Number(rawCfg?.regime_boost_multiplier) || 1.35, 1.0, 3.0),
    regime_throttle_multiplier: clamp(Number(rawCfg?.regime_throttle_multiplier) || 0.4, 0.1, 1.0),
    regime_max_risk_pct: clamp(Number(rawCfg?.regime_max_risk_pct) || 4.0, 0.1, 20.0),
    kelly_fraction: clamp(Number(rawCfg?.kelly_fraction) || 0.25, 0.05, 1.0),
    kelly_window_trades: Math.round(clamp(Number(rawCfg?.kelly_window_trades) || 30, 10, 200)),
    kelly_min_risk_pct: Math.min(rawKellyMin, rawKellyMax),
    kelly_max_risk_pct: Math.max(rawKellyMin, rawKellyMax),
  };
}

/**
 * Builds the config patch to apply when the user clicks "Apply Sizing to Strategy".
 */
export function buildAdaptiveSizingPatch(whatIfConfig) {
  const c = normalizeAdaptiveConfig(whatIfConfig);
  return {
    risk_scaling_mode: c.risk_scaling_mode,
    adaptive_scale_max_total_risk: c.adaptive_scale_max_total_risk,
    martingale_enabled: c.risk_scaling_mode === 'martingale',
    martingale_multiplier: c.martingale_multiplier,
    martingale_max_steps: c.martingale_max_steps,
    martingale_reset_threshold_pct: c.martingale_reset_threshold_pct,
    martingale_post_reset_behavior: c.martingale_post_reset_behavior,
    anti_martingale_multiplier: c.anti_martingale_multiplier,
    anti_martingale_max_steps: c.anti_martingale_max_steps,
    anti_martingale_max_risk_pct: c.anti_martingale_max_risk_pct,
    cold_throttle_step_factor: c.cold_throttle_step_factor,
    cold_throttle_min_multiplier: c.cold_throttle_min_multiplier,
    cold_throttle_recovery_wins: c.cold_throttle_recovery_wins,
    regime_window_trades: c.regime_window_trades,
    regime_pf_boost_threshold: c.regime_pf_boost_threshold,
    regime_pf_cut_threshold: c.regime_pf_cut_threshold,
    regime_wr_boost_pct: c.regime_wr_boost_pct,
    regime_boost_multiplier: c.regime_boost_multiplier,
    regime_throttle_multiplier: c.regime_throttle_multiplier,
    regime_max_risk_pct: c.regime_max_risk_pct,
    kelly_fraction: c.kelly_fraction,
    kelly_window_trades: c.kelly_window_trades,
    kelly_min_risk_pct: c.kelly_min_risk_pct,
    kelly_max_risk_pct: c.kelly_max_risk_pct,
  };
}

/**
 * Stage 1: Pre-normalize raw trade objects into chronological typed arrays.
 * Call inside `useMemo(() => extractTradeVectors(trades, startingBalance, baseRiskPct), [trades, startingBalance, baseRiskPct])`.
 */
export function extractTradeVectors(trades, startingBalance = 10000, fallbackBaseRiskPct = 1.0) {
  if (!Array.isArray(trades) || trades.length === 0) {
    return {
      count: 0,
      startingBalance: Math.max(100, Number(startingBalance) || 10000),
      rMultiples: new Float64Array(0),
      flatPnls: new Float64Array(0),
      timestamps: new Float64Array(0),
      entryTimestamps: new Float64Array(0),
      actualMultipliers: new Float64Array(0),
      symbols: [],
      hasConcurrentEntryTimes: false,
    };
  }

  // Filter closed trades & sort chronologically only if out-of-order
  const valid = [];
  let needsSort = false;
  let prevTs = -Infinity;

  for (let i = 0; i < trades.length; i++) {
    const t = trades[i];
    if (!t) continue;
    const status = typeof t.status === 'string' ? t.status.toUpperCase() : 'CLOSED';
    if (status === 'OPEN' || status === 'ENTRY_FAILED') continue;
    const pnl = Number(t.pnl);
    if (!Number.isFinite(pnl)) continue;

    const rawTs = t.exit_ts ?? t.closed_at ?? t.exit_time ?? t.timestamp ?? t.exitTs ?? t.entry_ts ?? t.entryTs ?? i;
    const ts = typeof rawTs === 'number' ? rawTs : (Date.parse(rawTs) || i);
    const rawEntryTs = t.entry_ts ?? t.opened_at ?? t.entry_time ?? t.entryTs;
    const parsedEntryTs = typeof rawEntryTs === 'number'
      ? rawEntryTs
      : (rawEntryTs != null ? Date.parse(rawEntryTs) : NaN);
    const hasRealEntry = Number.isFinite(parsedEntryTs) && parsedEntryTs > 0 && parsedEntryTs <= ts;
    const entryTs = hasRealEntry ? parsedEntryTs : ts;
    if (ts < prevTs) needsSort = true;
    prevTs = ts;
    valid.push({ t, ts, entryTs, hasRealEntry, pnl });
  }

  if (needsSort) {
    valid.sort((a, b) => a.ts - b.ts);
  }

  const n = valid.length;
  const startBal = Math.max(100, Number(startingBalance) || 10000);
  const baseRisk = Math.max(0.05, Number(fallbackBaseRiskPct) || 1.0);
  const rMultiples = new Float64Array(n);
  const flatPnls = new Float64Array(n);
  const timestamps = new Float64Array(n);
  const entryTimestamps = new Float64Array(n);
  const actualMultipliers = new Float64Array(n);
  const symbols = new Array(n);

  let runningEstBal = startBal;
  let anyRealEntry = false;
  let maxEntrySeen = -Infinity;
  let hasConcurrentEntryTimes = false;

  for (let i = 0; i < n; i++) {
    const { t, ts, entryTs, hasRealEntry, pnl } = valid[i];
    const multRaw = Number(t.risk_multiplier ?? t.martingale_multiplier);
    const actualMult = Number.isFinite(multRaw) && multRaw > 0 ? multRaw : 1.0;

    // Derive flat (1.0x) dollar PnL and R-multiple consistently
    const flatPnl = actualMult > 0 ? pnl / actualMult : pnl;
    const riskBase = Number(t.initial_risk_usdt) || Number(t.risk_usdt) || 0;
    let r = 0;
    if (riskBase > 1e-9) {
      r = pnl / riskBase;
    } else if (Number.isFinite(Number(t.rr)) && Number(t.rr) !== 0) {
      r = Number(t.rr);
    } else {
      const estRiskUnit = Math.max(1, runningEstBal * (baseRisk / 100));
      r = flatPnl / estRiskUnit;
    }

    rMultiples[i] = r;
    flatPnls[i] = flatPnl;
    timestamps[i] = ts;
    entryTimestamps[i] = entryTs;
    actualMultipliers[i] = actualMult;
    symbols[i] = t.symbol || 'UNKNOWN';
    runningEstBal = Math.max(10, runningEstBal + flatPnl);

    if (hasRealEntry) {
      anyRealEntry = true;
      if (i > 0 && entryTs < timestamps[i - 1]) {
        hasConcurrentEntryTimes = true;
      }
      if (entryTs > maxEntrySeen) maxEntrySeen = entryTs;
    }
  }

  // Also detect out-of-order entry sequence across exit-sorted trades
  if (anyRealEntry && !hasConcurrentEntryTimes) {
    for (let i = 1; i < n; i++) {
      if (entryTimestamps[i] < entryTimestamps[i - 1]) {
        hasConcurrentEntryTimes = true;
        break;
      }
    }
  }

  return {
    count: n,
    startingBalance: startBal,
    rMultiples,
    flatPnls,
    timestamps,
    entryTimestamps,
    actualMultipliers,
    symbols,
    hasConcurrentEntryTimes,
  };
}

/**
 * Stage 2: Single-pass O(N) adaptive risk replay + O(1) sliding window metrics + extreme-preserving downsampling.
 *
 * Returns compact bucketed arrays (length `<= maxBuckets`, default 160) ready for zero-allocation SVG path building.
 */
export function runAdaptiveReplay(vectors, rawConfig = {}, options = {}) {
  const cfg = normalizeAdaptiveConfig(rawConfig);
  const n = vectors?.count || 0;
  const maxBuckets = Math.max(16, Math.min(200, Number(options.maxBuckets) || 160));
  const defaultWindow = cfg.risk_scaling_mode === 'fractional_kelly'
    ? cfg.kelly_window_trades
    : cfg.regime_window_trades;
  const rollingWindow = Math.round(clamp(Number(options.rollingWindow ?? defaultWindow) || 20, 5, 200));
  const startBal = Math.max(100, Number(options.startingBalance ?? vectors?.startingBalance) || 10000);

  if (n === 0) {
    return {
      count: 0,
      bucketCount: 0,
      config: cfg,
      rollingWindow,
      startingBalance: startBal,
      buckets: [],
      summary: {
        flatNetPnl: 0,
        adaptiveNetPnl: 0,
        pnlDelta: 0,
        flatEndingBalance: startBal,
        adaptiveEndingBalance: startBal,
        flatMaxDrawdown: 0,
        flatMaxDrawdownPct: 0,
        adaptiveMaxDrawdown: 0,
        adaptiveMaxDrawdownPct: 0,
        drawdownDeltaPct: 0,
        flatProfitFactor: 0,
        adaptiveProfitFactor: 0,
        winRatePct: 0,
        rollingPfCoverageFlatPct: 0,
        rollingPfCoverageAdaptivePct: 0,
        peakMultiplier: 1.0,
        minMultiplier: 1.0,
        baseMaxTotalRiskPct: cfg.max_total_risk_pct,
        minEffectiveMaxTotalRiskPct: cfg.max_total_risk_pct,
        peakEffectiveMaxTotalRiskPct: cfg.max_total_risk_pct,
        resetCount: 0,
        boostedTrades: 0,
        throttledTrades: 0,
      },
      extents: {
        equityMin: startBal,
        equityMax: startBal,
        pfMax: 3.0,
        multMin: 0.25,
        multMax: 2.0,
      },
    };
  }

  const { rMultiples, flatPnls, timestamps, entryTimestamps, symbols } = vectors;
  const concurrentCausal = Boolean(vectors?.hasConcurrentEntryTimes && entryTimestamps && entryTimestamps.length === n);
  const mode = cfg.risk_scaling_mode;
  const baseRiskPct = cfg.risk_pct_per_trade;
  const regimeMinSample = Math.min(cfg.regime_window_trades, Math.max(3, Math.ceil(cfg.regime_window_trades * 0.25)));
  const kellyMinSample = Math.min(cfg.kelly_window_trades, Math.max(5, Math.ceil(cfg.kelly_window_trades * 0.25)));

  // Shared pure decision evaluator used by both the concurrent entry-time causal pass and sequential pass
  const evaluateDecision = (
    cConWins,
    cConLosses,
    cThrottleStep,
    cRingCount,
    cRingWinCount,
    cRingLossCount,
    cRingGrossWin,
    cRingGrossLoss,
  ) => {
    let dMult = 1.0;
    let dReset = false;
    let dState = 'neutral';
    let dFullKelly = null;

    if (mode === 'martingale') {
      if (cConLosses > 0) {
        const steps = Math.min(cConLosses, cfg.martingale_max_steps);
        const candMult = Math.pow(cfg.martingale_multiplier, steps);
        if (baseRiskPct * candMult > cfg.martingale_reset_threshold_pct) {
          dMult = 1.0;
          dReset = true;
          dState = 'reset';
        } else {
          dMult = round4(candMult);
          dState = 'boost';
        }
      }
    } else if (mode === 'anti_martingale') {
      if (cConWins > 0) {
        const steps = Math.min(cConWins, cfg.anti_martingale_max_steps);
        const candMult = Math.pow(cfg.anti_martingale_multiplier, steps);
        const maxMultByRisk = Math.max(1.0, cfg.anti_martingale_max_risk_pct / baseRiskPct);
        dMult = round4(Math.min(candMult, maxMultByRisk));
        dState = dMult > 1.0001 ? 'boost' : 'neutral';
      }
    } else if (mode === 'cold_throttle') {
      if (cThrottleStep > 0) {
        const rawMult = Math.pow(cfg.cold_throttle_step_factor, cThrottleStep);
        dMult = round4(Math.max(cfg.cold_throttle_min_multiplier, rawMult));
        dState = dMult < 0.9999 ? 'throttle' : 'neutral';
      }
    } else if (mode === 'regime_scaler') {
      if (cRingCount >= regimeMinSample) {
        const curRawPf = cRingGrossLoss > 1e-9
          ? cRingGrossWin / cRingGrossLoss
          : (cRingGrossWin > 0 ? 99 : 1.0);
        const curWrPct = (cRingWinCount / cRingCount) * 100;
        if (curRawPf >= cfg.regime_pf_boost_threshold && curWrPct >= cfg.regime_wr_boost_pct) {
          const maxMultByRisk = Math.max(1.0, cfg.regime_max_risk_pct / baseRiskPct);
          dMult = round4(Math.min(cfg.regime_boost_multiplier, maxMultByRisk));
          dState = dMult > 1.0001 ? 'boost' : 'neutral';
        } else if (curRawPf <= cfg.regime_pf_cut_threshold) {
          dMult = round4(cfg.regime_throttle_multiplier);
          dState = dMult < 0.9999 ? 'throttle' : 'neutral';
        }
      }
    } else if (mode === 'auto_edge') {
      if (cRingCount < regimeMinSample) {
        if (cThrottleStep > 0) {
          dMult = round4(Math.max(cfg.cold_throttle_min_multiplier, Math.pow(cfg.cold_throttle_step_factor, cThrottleStep)));
          dState = dMult < 0.9999 ? 'throttle' : 'neutral';
        }
      } else {
        const winRate = cRingWinCount / cRingCount;
        const curWrPct = winRate * 100;
        const curRawPf = cRingGrossLoss > 1e-9
          ? cRingGrossWin / cRingGrossLoss
          : (cRingGrossWin > 0 ? 99 : 1.0);
        const avgWin = cRingWinCount > 0 ? cRingGrossWin / cRingWinCount : 0;
        const avgLoss = cRingLossCount > 0 ? cRingGrossLoss / cRingLossCount : 0;
        const payoffRatio = avgLoss > 1e-9 ? avgWin / avgLoss : (avgWin > 0 ? 10.0 : 0);
        const fullKelly = payoffRatio > 1e-9 ? (winRate - (1 - winRate) / payoffRatio) : 0;
        dFullKelly = round4(fullKelly * 100);

        if (curRawPf <= cfg.regime_pf_cut_threshold || fullKelly <= 0) {
          const coldFloor = Math.min(cfg.cold_throttle_min_multiplier, cfg.regime_throttle_multiplier);
          const streakMult = Math.max(coldFloor, Math.pow(cfg.cold_throttle_step_factor, Math.max(1, cThrottleStep)));
          dMult = round4(Math.min(cfg.regime_throttle_multiplier, streakMult));
          dState = dMult < 0.9999 ? 'throttle' : 'neutral';
        } else if (curRawPf >= cfg.regime_pf_boost_threshold && curWrPct >= cfg.regime_wr_boost_pct && fullKelly > 0) {
          const kellyCapRiskPct = clamp(dFullKelly * cfg.kelly_fraction, cfg.kelly_min_risk_pct, cfg.kelly_max_risk_pct);
          const hardCapRiskPct = Math.min(cfg.anti_martingale_max_risk_pct, cfg.regime_max_risk_pct, Math.max(baseRiskPct, kellyCapRiskPct));
          const winSteps = Math.min(cConWins, cfg.anti_martingale_max_steps);
          const streakBoost = winSteps > 0 ? Math.pow(cfg.anti_martingale_multiplier, winSteps) : 1.0;
          const maxMult = Math.max(1.0, hardCapRiskPct / baseRiskPct);
          dMult = round4(Math.min(cfg.regime_boost_multiplier * streakBoost, maxMult));
          dState = dMult > 1.0001 ? 'boost' : 'neutral';
        } else if (cThrottleStep > 0) {
          dMult = round4(Math.max(cfg.cold_throttle_min_multiplier, Math.pow(cfg.cold_throttle_step_factor, cThrottleStep)));
          dState = dMult < 0.9999 ? 'throttle' : 'neutral';
        }
      }
    } else if (mode === 'fractional_kelly') {
      if (cRingCount >= kellyMinSample) {
        const winRate = cRingWinCount / cRingCount;
        const avgWin = cRingWinCount > 0 ? cRingGrossWin / cRingWinCount : 0;
        const avgLoss = cRingLossCount > 0 ? cRingGrossLoss / cRingLossCount : 0;
        const payoffRatio = avgLoss > 1e-9 ? avgWin / avgLoss : (avgWin > 0 ? 10.0 : 0);
        const fullKelly = payoffRatio > 1e-9 ? (winRate - (1 - winRate) / payoffRatio) : 0;
        dFullKelly = round4(fullKelly * 100);
        const rawTargetRiskPct = fullKelly > 0 ? dFullKelly * cfg.kelly_fraction : 0;
        const targetRiskPct = clamp(rawTargetRiskPct, cfg.kelly_min_risk_pct, cfg.kelly_max_risk_pct);
        dMult = round4(targetRiskPct / baseRiskPct);
        dState = dMult > 1.0001 ? 'boost' : dMult < 0.9999 ? 'throttle' : 'neutral';
      }
    }

    return { mult: dMult, thresholdReset: dReset, regimeState: dState, fullKellyPct: dFullKelly };
  };

  // Optional strict entry-time causal pre-pass for overlapping concurrent trades
  let assignedMult = null;
  let assignedReset = null;
  let assignedState = null;
  let assignedKelly = null;
  let assignedEntryEqRatio = null;

  if (concurrentCausal) {
    assignedMult = new Float64Array(n);
    assignedReset = new Uint8Array(n);
    assignedState = new Array(n);
    assignedKelly = new Float64Array(n);
    assignedKelly.fill(NaN);
    assignedEntryEqRatio = new Float64Array(n);
    const hasAssigned = new Uint8Array(n);

    const entryOrder = new Array(n);
    for (let k = 0; k < n; k++) entryOrder[k] = k;
    entryOrder.sort((a, b) => (entryTimestamps[a] - entryTimestamps[b]) || (timestamps[a] - timestamps[b]) || (a - b));

    const cRing = new Float64Array(rollingWindow);
    let cHead = 0;
    let cCount = 0;
    let cWinCount = 0;
    let cLossCount = 0;
    let cGrossWin = 0;
    let cGrossLoss = 0;
    let cConWins = 0;
    let cConLosses = 0;
    let cThrottleStep = 0;
    let cRecoveryWins = 0;
    let cFlatEq = startBal;
    let cAdaptEq = startBal;
    let exitPtr = 0;

    const settleTrade = (idx) => {
      const sFlatPnl = flatPnls[idx];
      const sR = rMultiples[idx];
      const sAdaptPnl = sFlatPnl * assignedMult[idx] * assignedEntryEqRatio[idx];
      cFlatEq += sFlatPnl;
      cAdaptEq += sAdaptPnl;

      if (cCount === rollingWindow) {
        const ex = cRing[cHead];
        if (ex > 0) {
          cGrossWin = Math.max(0, cGrossWin - ex);
          cWinCount = Math.max(0, cWinCount - 1);
        } else if (ex < 0) {
          cGrossLoss = Math.max(0, cGrossLoss + ex);
          cLossCount = Math.max(0, cLossCount - 1);
        }
      } else {
        cCount++;
      }
      cRing[cHead] = sR;
      if (sR > 0) {
        cGrossWin += sR;
        cWinCount++;
      } else if (sR < 0) {
        cGrossLoss += -sR;
        cLossCount++;
      }
      cHead = (cHead + 1) % rollingWindow;

      if (sFlatPnl > 0) {
        cConWins++;
        cConLosses = 0;
        if (cThrottleStep > 0) {
          cRecoveryWins++;
          if (cRecoveryWins >= cfg.cold_throttle_recovery_wins) {
            cThrottleStep = 0;
            cRecoveryWins = 0;
          }
        }
      } else if (sFlatPnl < 0) {
        cConWins = 0;
        if (assignedReset[idx] && cfg.martingale_post_reset_behavior === 'restart') {
          cConLosses = 0;
        } else {
          cConLosses++;
        }
        cRecoveryWins = 0;
        cThrottleStep = Math.min(cThrottleStep + 1, 20);
      }
    };

    for (let e = 0; e < n; e++) {
      const j = entryOrder[e];
      const eTs = entryTimestamps[j];
      while (exitPtr < n && (timestamps[exitPtr] < eTs || (timestamps[exitPtr] === eTs && hasAssigned[exitPtr]))) {
        settleTrade(exitPtr);
        exitPtr++;
      }
      const d = evaluateDecision(cConWins, cConLosses, cThrottleStep, cCount, cWinCount, cLossCount, cGrossWin, cGrossLoss);
      assignedMult[j] = d.mult;
      assignedReset[j] = d.thresholdReset ? 1 : 0;
      assignedState[j] = d.regimeState;
      assignedKelly[j] = d.fullKellyPct != null ? d.fullKellyPct : NaN;
      assignedEntryEqRatio[j] = cFlatEq > 1e-6 ? Math.max(0.05, cAdaptEq / cFlatEq) : 1.0;
      hasAssigned[j] = 1;
    }
  }

  // Ring buffer for display rolling metrics & O(1) Kelly payoff odds
  const rawUnitRing = new Float64Array(rollingWindow);
  const flatPnlRing = new Float64Array(rollingWindow);
  const adaptPnlRing = new Float64Array(rollingWindow);
  let ringHead = 0;
  let ringCount = 0;
  let ringRawGrossWin = 0;
  let ringRawGrossLoss = 0;
  let ringWinCount = 0;
  let ringLossCount = 0;
  let ringFlatGrossWin = 0;
  let ringFlatGrossLoss = 0;
  let ringAdaptGrossWin = 0;
  let ringAdaptGrossLoss = 0;

  // Adaptive sizing scalar state
  let consecutiveLosses = 0;
  let consecutiveWins = 0;
  let throttleStep = 0;
  let recoveryWinCount = 0;
  let signedStreak = 0;

  // Equity & drawdown accumulators
  let flatEquity = startBal;
  let adaptEquity = startBal;
  let flatPeak = startBal;
  let adaptPeak = startBal;
  let flatMaxDd = 0;
  let flatMaxDdPct = 0;
  let adaptMaxDd = 0;
  let adaptMaxDdPct = 0;

  // Overall totals
  let flatGrossWin = 0;
  let flatGrossLoss = 0;
  let adaptGrossWin = 0;
  let adaptGrossLoss = 0;
  let totalWins = 0;
  let rollingQualifiedCount = 0;
  let rollingFlatAbove12 = 0;
  let rollingAdaptAbove12 = 0;
  let peakMultiplier = 1.0;
  let minMultiplier = 1.0;
  const baseMaxTotalRisk = cfg.max_total_risk_pct;
  const scaleMaxTotalRisk = cfg.adaptive_scale_max_total_risk;
  let minEffectiveMaxTotalRiskPct = baseMaxTotalRisk;
  let peakEffectiveMaxTotalRiskPct = baseMaxTotalRisk;
  let resetCount = 0;
  let boostedTrades = 0;
  let throttledTrades = 0;

  // Downsampling bucket state (single-pass extreme-preserving)
  const bucketCount = Math.min(n, maxBuckets);
  const bucketSize = n / bucketCount;
  const buckets = new Array(bucketCount);

  let equityMin = startBal;
  let equityMax = startBal;
  let pfMax = 2.5;
  let multMin = 1.0;
  let multMax = 1.5;

  let curBucketIdx = 0;
  let nextBucketEnd = bucketSize;

  // Per-bucket accumulators (avoid allocations inside the N loop)
  let bStartIdx = 0;
  let bEndIdx = 0;
  let bTs = timestamps[0];
  let bSymbol = symbols[0];
  let bFlatEq = startBal;
  let bAdaptEq = startBal;
  let bAdaptEqExtreme = startBal;
  let bAdaptEqMaxDev = -1;
  let bFlatDdPct = 0;
  let bAdaptDdPct = 0;
  let bRawPf = 1.0;
  let bAdaptPf = 1.0;
  let bWinRate = 0;
  let bMultSum = 0;
  let bMultPeak = 1.0;
  let bMultMin = 1.0;
  let bCount = 0;
  let bReset = false;
  let bStreakSigned = 0;
  let bRegimeState = 'neutral';
  let bFullKellyPct = null;
  let bLastPnlAdapt = 0;
  let bLastPnlFlat = 0;

  const resetBucketAccum = (idx) => {
    bStartIdx = idx;
    bEndIdx = idx;
    bTs = timestamps[idx] || 0;
    bSymbol = symbols[idx] || '';
    bFlatEq = flatEquity;
    bAdaptEq = adaptEquity;
    bAdaptEqExtreme = adaptEquity;
    bAdaptEqMaxDev = -1;
    bFlatDdPct = 0;
    bAdaptDdPct = 0;
    bRawPf = 1.0;
    bAdaptPf = 1.0;
    bWinRate = 0;
    bMultSum = 0;
    bMultPeak = 0;
    bMultMin = Infinity;
    bCount = 0;
    bReset = false;
    bStreakSigned = 0;
    bRegimeState = 'neutral';
    bFullKellyPct = null;
    bLastPnlAdapt = 0;
    bLastPnlFlat = 0;
  };
  resetBucketAccum(0);

  const flushBucket = (targetIdx) => {
    const avgMult = bCount > 0 ? bMultSum / bCount : 1.0;
    // Pick the extreme multiplier that deviates most from 1.0 so throttle dips & boost spikes remain visible
    const peakDev = Math.abs(bMultPeak - 1.0);
    const minDev = Math.abs(bMultMin - 1.0);
    const displayMult = bCount === 1
      ? avgMult
      : (peakDev >= minDev ? bMultPeak : bMultMin);

    buckets[targetIdx] = {
      index: targetIdx,
      tradeStart: bStartIdx + 1,
      tradeEnd: bEndIdx + 1,
      timestamp: bTs,
      symbol: bSymbol,
      flatEquity: bFlatEq,
      adaptiveEquity: bAdaptEq,
      adaptiveEquityExtreme: bAdaptEqExtreme,
      flatDdPct: bFlatDdPct,
      adaptiveDdPct: bAdaptDdPct,
      rawRollingPf: bRawPf,
      adaptiveRollingPf: bAdaptPf,
      rollingWinRate: bWinRate,
      multiplier: round4(displayMult),
      avgMultiplier: round4(avgMult),
      effectiveMaxTotalRiskPct: computeEffectiveMaxTotalRiskPct(
        baseMaxTotalRisk,
        baseRiskPct,
        displayMult,
        mode,
        scaleMaxTotalRisk,
      ),
      fullKellyPct: bFullKellyPct,
      streakSigned: bStreakSigned,
      regimeState: bRegimeState,
      thresholdReset: bReset,
      lastFlatPnl: bLastPnlFlat,
      lastAdaptivePnl: bLastPnlAdapt,
    };

    if (bFlatEq < equityMin) equityMin = bFlatEq;
    if (bFlatEq > equityMax) equityMax = bFlatEq;
    if (bAdaptEq < equityMin) equityMin = bAdaptEq;
    if (bAdaptEq > equityMax) equityMax = bAdaptEq;
    if (bRawPf > pfMax) pfMax = bRawPf;
    if (bAdaptPf > pfMax) pfMax = bAdaptPf;
    if (displayMult < multMin) multMin = displayMult;
    if (displayMult > multMax) multMax = displayMult;
  };

  for (let i = 0; i < n; i++) {
    // 1. Resolve multiplier strictly causally (pre-computed at entry time for concurrent trades)
    let mult = 1.0;
    let thresholdReset = false;
    let regimeState = 'neutral';
    let fullKellyPct = null;

    if (concurrentCausal) {
      mult = assignedMult[i];
      thresholdReset = assignedReset[i] === 1;
      regimeState = assignedState[i];
      fullKellyPct = Number.isNaN(assignedKelly[i]) ? null : assignedKelly[i];
      if (thresholdReset) resetCount++;
    } else {
      const d = evaluateDecision(
        consecutiveWins,
        consecutiveLosses,
        throttleStep,
        ringCount,
        ringWinCount,
        ringLossCount,
        ringRawGrossWin,
        ringRawGrossLoss,
      );
      mult = d.mult;
      thresholdReset = d.thresholdReset;
      regimeState = d.regimeState;
      fullKellyPct = d.fullKellyPct;
      if (thresholdReset) resetCount++;
    }

    if (mult > peakMultiplier) peakMultiplier = mult;
    if (mult < minMultiplier) minMultiplier = mult;
    const effMaxTotalRisk = computeEffectiveMaxTotalRiskPct(
      baseMaxTotalRisk,
      baseRiskPct,
      mult,
      mode,
      scaleMaxTotalRisk,
    );
    if (effMaxTotalRisk > peakEffectiveMaxTotalRiskPct) peakEffectiveMaxTotalRiskPct = effMaxTotalRisk;
    if (effMaxTotalRisk < minEffectiveMaxTotalRiskPct) minEffectiveMaxTotalRiskPct = effMaxTotalRisk;
    if (mult > 1.0001) boostedTrades++;
    else if (mult < 0.9999) throttledTrades++;

    // 2. Realize trade `i` PnL under Flat (1.0x) vs Adaptive (`mult` scaled by entry-time equity ratio)
    const r = rMultiples[i];
    const flatPnl = flatPnls[i];
    const equityRatio = concurrentCausal
      ? assignedEntryEqRatio[i]
      : (flatEquity > 1e-6 ? Math.max(0.05, adaptEquity / flatEquity) : 1.0);
    const adaptPnl = flatPnl * mult * equityRatio;

    flatEquity += flatPnl;
    adaptEquity += adaptPnl;

    if (flatEquity > flatPeak) flatPeak = flatEquity;
    if (adaptEquity > adaptPeak) adaptPeak = adaptEquity;

    const flatDd = Math.max(0, flatPeak - flatEquity);
    const flatDdPct = flatPeak > 0 ? (flatDd / flatPeak) * 100 : 0;
    const adaptDd = Math.max(0, adaptPeak - adaptEquity);
    const adaptDdPct = adaptPeak > 0 ? (adaptDd / adaptPeak) * 100 : 0;

    if (flatDd > flatMaxDd) flatMaxDd = flatDd;
    if (flatDdPct > flatMaxDdPct) flatMaxDdPct = flatDdPct;
    if (adaptDd > adaptMaxDd) adaptMaxDd = adaptDd;
    if (adaptDdPct > adaptMaxDdPct) adaptMaxDdPct = adaptDdPct;

    if (flatPnl > 0) {
      flatGrossWin += flatPnl;
      totalWins++;
    } else if (flatPnl < 0) {
      flatGrossLoss += -flatPnl;
    }

    if (adaptPnl > 0) adaptGrossWin += adaptPnl;
    else if (adaptPnl < 0) adaptGrossLoss += -adaptPnl;

    // 3. Update O(1) sliding window ring sums AFTER trade `i` settles
    if (ringCount === rollingWindow) {
      const exRaw = rawUnitRing[ringHead];
      if (exRaw > 0) {
        ringRawGrossWin = Math.max(0, ringRawGrossWin - exRaw);
        ringWinCount = Math.max(0, ringWinCount - 1);
      } else if (exRaw < 0) {
        ringRawGrossLoss = Math.max(0, ringRawGrossLoss + exRaw);
        ringLossCount = Math.max(0, ringLossCount - 1);
      }

      const exFlat = flatPnlRing[ringHead];
      if (exFlat > 0) ringFlatGrossWin = Math.max(0, ringFlatGrossWin - exFlat);
      else if (exFlat < 0) ringFlatGrossLoss = Math.max(0, ringFlatGrossLoss + exFlat);

      const exAdapt = adaptPnlRing[ringHead];
      if (exAdapt > 0) ringAdaptGrossWin = Math.max(0, ringAdaptGrossWin - exAdapt);
      else if (exAdapt < 0) ringAdaptGrossLoss = Math.max(0, ringAdaptGrossLoss + exAdapt);
    } else {
      ringCount++;
    }

    rawUnitRing[ringHead] = r;
    flatPnlRing[ringHead] = flatPnl;
    adaptPnlRing[ringHead] = adaptPnl;

    if (r > 0) {
      ringRawGrossWin += r;
      ringWinCount++;
    } else if (r < 0) {
      ringRawGrossLoss += -r;
      ringLossCount++;
    }

    if (flatPnl > 0) ringFlatGrossWin += flatPnl;
    else if (flatPnl < 0) ringFlatGrossLoss += -flatPnl;

    if (adaptPnl > 0) ringAdaptGrossWin += adaptPnl;
    else if (adaptPnl < 0) ringAdaptGrossLoss += -adaptPnl;

    ringHead = (ringHead + 1) % rollingWindow;

    // Compute capped display rolling PF (0..5.0 cap keeps chart Y-axis legible)
    const rawRollingPf = ringFlatGrossLoss > 1e-9
      ? Math.min(5.0, ringFlatGrossWin / ringFlatGrossLoss)
      : (ringFlatGrossWin > 0 ? 5.0 : 1.0);
    const adaptiveRollingPf = ringAdaptGrossLoss > 1e-9
      ? Math.min(5.0, ringAdaptGrossWin / ringAdaptGrossLoss)
      : (ringAdaptGrossWin > 0 ? 5.0 : 1.0);
    const rollingWinRate = ringCount > 0 ? (ringWinCount / ringCount) * 100 : 0;

    if (ringCount >= Math.min(5, rollingWindow)) {
      rollingQualifiedCount++;
      if (rawRollingPf >= 1.2) rollingFlatAbove12++;
      if (adaptiveRollingPf >= 1.2) rollingAdaptAbove12++;
    }

    // 4. Advance streak & throttle state for trade `i + 1`
    if (flatPnl > 0) {
      consecutiveWins++;
      consecutiveLosses = 0;
      signedStreak = signedStreak > 0 ? signedStreak + 1 : 1;
      if (throttleStep > 0) {
        recoveryWinCount++;
        if (recoveryWinCount >= cfg.cold_throttle_recovery_wins) {
          throttleStep = 0;
          recoveryWinCount = 0;
        }
      }
    } else if (flatPnl < 0) {
      consecutiveWins = 0;
      signedStreak = signedStreak < 0 ? signedStreak - 1 : -1;
      if (thresholdReset && cfg.martingale_post_reset_behavior === 'restart') {
        consecutiveLosses = 0;
      } else {
        consecutiveLosses++;
      }
      recoveryWinCount = 0;
      throttleStep = Math.min(throttleStep + 1, 20);
    }

    // 5. Update single-pass bucket accumulator
    bEndIdx = i;
    bTs = timestamps[i] || bTs;
    bSymbol = symbols[i] || bSymbol;
    bFlatEq = flatEquity;
    bAdaptEq = adaptEquity;
    const eqDev = Math.abs(adaptEquity - flatEquity);
    if (eqDev > bAdaptEqMaxDev) {
      bAdaptEqMaxDev = eqDev;
      bAdaptEqExtreme = adaptEquity;
    }
    if (flatDdPct > bFlatDdPct) bFlatDdPct = flatDdPct;
    if (adaptDdPct > bAdaptDdPct) bAdaptDdPct = adaptDdPct;
    bRawPf = rawRollingPf;
    bAdaptPf = adaptiveRollingPf;
    bWinRate = rollingWinRate;
    bMultSum += mult;
    if (mult > bMultPeak) bMultPeak = mult;
    if (mult < bMultMin) bMultMin = mult;
    bCount++;
    if (thresholdReset) bReset = true;
    bStreakSigned = signedStreak;
    bRegimeState = thresholdReset ? 'reset' : (bReset ? 'reset' : regimeState);
    bFullKellyPct = fullKellyPct;
    bLastPnlFlat = flatPnl;
    bLastPnlAdapt = adaptPnl;

    if (i + 1 >= nextBucketEnd || i === n - 1) {
      flushBucket(curBucketIdx);
      curBucketIdx++;
      nextBucketEnd = (curBucketIdx + 1) * bucketSize;
      if (i + 1 < n) {
        resetBucketAccum(i + 1);
      }
    }
  }

  // Trim if rounding left any trailing empty slot
  const finalBuckets = curBucketIdx < buckets.length ? buckets.slice(0, curBucketIdx) : buckets;

  const flatNetPnl = flatEquity - startBal;
  const adaptiveNetPnl = adaptEquity - startBal;
  const flatPf = flatGrossLoss > 1e-9 ? flatGrossWin / flatGrossLoss : (flatGrossWin > 0 ? 99 : 0);
  const adaptPf = adaptGrossLoss > 1e-9 ? adaptGrossWin / adaptGrossLoss : (adaptGrossWin > 0 ? 99 : 0);

  return {
    count: n,
    bucketCount: finalBuckets.length,
    concurrentCausal,
    config: cfg,
    rollingWindow,
    startingBalance: startBal,
    buckets: finalBuckets,
    summary: {
      flatNetPnl: Number(flatNetPnl.toFixed(2)),
      adaptiveNetPnl: Number(adaptiveNetPnl.toFixed(2)),
      pnlDelta: Number((adaptiveNetPnl - flatNetPnl).toFixed(2)),
      flatEndingBalance: Number(flatEquity.toFixed(2)),
      adaptiveEndingBalance: Number(adaptEquity.toFixed(2)),
      flatMaxDrawdown: Number(flatMaxDd.toFixed(2)),
      flatMaxDrawdownPct: Number(flatMaxDdPct.toFixed(2)),
      adaptiveMaxDrawdown: Number(adaptMaxDd.toFixed(2)),
      adaptiveMaxDrawdownPct: Number(adaptMaxDdPct.toFixed(2)),
      drawdownDeltaPct: Number((adaptMaxDdPct - flatMaxDdPct).toFixed(2)),
      flatProfitFactor: Number(Math.min(99, flatPf).toFixed(2)),
      adaptiveProfitFactor: Number(Math.min(99, adaptPf).toFixed(2)),
      winRatePct: Number(((totalWins / n) * 100).toFixed(1)),
      rollingPfCoverageFlatPct: rollingQualifiedCount > 0 ? Number(((rollingFlatAbove12 / rollingQualifiedCount) * 100).toFixed(1)) : 0,
      rollingPfCoverageAdaptivePct: rollingQualifiedCount > 0 ? Number(((rollingAdaptAbove12 / rollingQualifiedCount) * 100).toFixed(1)) : 0,
      peakMultiplier: Number(peakMultiplier.toFixed(2)),
      minMultiplier: Number(minMultiplier.toFixed(2)),
      baseMaxTotalRiskPct: Number(baseMaxTotalRisk.toFixed(2)),
      minEffectiveMaxTotalRiskPct: Number(minEffectiveMaxTotalRiskPct.toFixed(2)),
      peakEffectiveMaxTotalRiskPct: Number(peakEffectiveMaxTotalRiskPct.toFixed(2)),
      resetCount,
      boostedTrades,
      throttledTrades,
    },
    extents: {
      equityMin,
      equityMax,
      pfMax: Math.min(5.0, Math.max(2.2, pfMax)),
      multMin: Math.min(0.25, multMin),
      multMax: Math.max(1.5, multMax),
    },
  };
}
